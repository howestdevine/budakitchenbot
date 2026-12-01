import { Feed } from 'feed'
import { Router } from 'itty-router'
import { json } from 'itty-router-extras'

import { translate } from './services/translation.js'
import { generateImage } from './services/image.js'

const router = Router()

const expiration = {
  expirationTtl: 20 * 60 * 60,
}

router.get('/', async (_, env) => {
  const data = await getData(env)
  return json(data)
})

// This runs on every request, so a failing image must not be retried each
// time: that burns the free daily Workers AI quota within hours.
const MAX_IMAGE_ATTEMPTS = 3
const MIN_MINUTES_BETWEEN_ATTEMPTS = 30

const getOrCreateImage = async (env) => {
  const dateKey = getDateKey()
  try {
    const storedMenu = await env.budakitchen.get(dateKey, { type: 'json' })
    if (!storedMenu || storedMenu.image) return

    const attempts = storedMenu.imageAttempts ?? 0
    const minutesSinceLastAttempt =
      (Date.now() - (storedMenu.imageAttemptAt ?? 0)) / 60000
    if (
      attempts >= MAX_IMAGE_ATTEMPTS ||
      minutesSinceLastAttempt < MIN_MINUTES_BETWEEN_ATTEMPTS
    ) {
      return
    }

    // Claim the attempt before the slow AI calls, so concurrent requests
    // (for example several RSS readers at once) skip instead of piling on.
    storedMenu.imageAttempts = attempts + 1
    storedMenu.imageAttemptAt = Date.now()
    await env.budakitchen.put(dateKey, JSON.stringify(storedMenu), expiration)

    if (!storedMenu.enmenu) {
      const translations = await Promise.all(
        storedMenu.menu.map((item) => translate(item, env)),
      )
      // translate() falls back to the Dutch text on error. Only keep the
      // result if something actually got translated, so a failed run is
      // retried on the next attempt.
      if (translations.some((t, i) => t !== storedMenu.menu[i])) {
        storedMenu.enmenu = translations
        await env.budakitchen.put(
          dateKey,
          JSON.stringify(storedMenu),
          expiration,
        )
      }
    }

    // Pick a random item for the image, in English when available
    const items = storedMenu.enmenu ?? storedMenu.menu
    const pickedItem = items[Math.floor(Math.random() * items.length)]
    const image = await generateImage(pickedItem, env)
    if (image) {
      storedMenu.image = image
      await env.budakitchen.put(dateKey, JSON.stringify(storedMenu), expiration)
    }
  } catch (e) {
    console.log('Error', e)
  }
}

router.post('/slack', async (_, env) => {
  const data = await getData(env)
  return json({
    response_type: `in_channel`,
    text: `Today's lunch at Buda Kitchen 🍽 `,
    attachments: [
      {
        text: data.menu.join('\n'),
      },
    ],
  })
})

router.get('/rss', async (_, env) => {
  const data = await getData(env)

  const feed = new Feed({
    title: 'Todays lunch at Buda Kitchen',
    description: 'Hungry yet?',
    id: 'https://budakitchen.be/',
    link: 'https://budakitchen.be/',
  })

  data.menu.forEach((item, index) => {
    feed.addItem({
      title: item,
      description: data.enmenu ? data.enmenu[index] : null,
      image:
        data.image ??
        'https://budakitchen.be/wp-content/uploads/2019/02/BUDA.jpg',
    })
  })

  return new Response(feed.rss2())
})

router.all('*', () => new Response('Not Found.', { status: 404 }))

const leadingZero = (n) => `${n}`.padStart(2, '0')

const getDateKey = () => {
  const today = new Date()
  return (
    '' +
    today.getFullYear() +
    leadingZero(today.getMonth() + 1) +
    leadingZero(today.getDate())
  )
}

const getData = async (env) => {
  const dateKey = getDateKey()
  let result = {
    menu: [
      'Het draait in de soep',
      'We zitten in de puree',
      'De mayonaise pakt niet',
    ],
  }

  let storedMenu = null

  try {
    storedMenu = await env.budakitchen.get(dateKey, { type: 'json' })

    if (!storedMenu) {
      console.log('storedMenu is null')
      const resp = await fetch('http://budakitchen.be/')

      const handler = new ElementHandler()
      const lunch = await new HTMLRewriter()
        .on('#short-menu-sec .short-menu p', handler)
        .transform(resp)
        .text()

      if (handler.result.length > 0) {
        await env.budakitchen.put(
          dateKey,
          JSON.stringify({ menu: handler.result }),
          expiration,
        )
        result = { menu: handler.result }
      }
    } else {
      result = storedMenu
    }
  } catch (e) {
    console.log(e)
  }
  await getOrCreateImage(env)

  return result
}

class ElementHandler {
  constructor() {
    this.result = []
  }

  text(text) {
    if (text.text.trim() != '') {
      this.result.push(text.text)
    }
  }
}

export default {
  scheduled: async (event, env, ctx) => {
    ctx.waitUntil(getData(env))
  },
  fetch: router.handle,
}
