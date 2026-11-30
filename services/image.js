const generateImage = async (prompt, env) => {
  const {
    CLOUDFLARE_ACCOUNT_ID,
    CLOUDINARY_CLOUD_NAME,
    CLOUDINARY_API_SECRET,
    CLOUDINARY_API_KEY,
  } = env

  if (
    !CLOUDINARY_CLOUD_NAME ||
    !CLOUDFLARE_ACCOUNT_ID ||
    !CLOUDINARY_API_SECRET ||
    !CLOUDINARY_API_KEY
  ) {
    throw new Error('Missing Cloudinary environment variables')
  }
  const API_URL = `https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/images/v1`

  // FLUX.2 takes multipart form data and returns { image: base64 }.
  // Keep width x height at or under 1 MP: that is billed at the flat
  // "first MP" rate and stays well inside the free daily neuron allocation.
  // A text overlay sits centred at about 3/4 of the height, so keep the
  // dish horizontally centred but in the top half, with empty table below.
  // FLUX.2 has no mask parameter, so this is a prompt hint, not a guarantee.
  const form = new FormData()
  form.append(
    'prompt',
    `Photograph without any lettering. A large plate of ${prompt} sits naturally on a light wooden table, resting flat on the tabletop with a soft shadow under it, seen from a natural three-quarter angle of about 45 degrees. The plate is horizontally centred and fills about half the width of the image; the centre of the plate and most of the food sit in the upper half of the image, only the front rim of the plate may reach just below the middle. Below the plate, the bottom of the image is empty, slightly out-of-focus tabletop. Room behind the table: a bright, modern, industrial food hall with a black open ceiling, white round concrete pillars, white tiled counters, lots of green plants and daylight through large windows, softly blurred. Photorealistic, highly detailed, sharp focus on the dish. The image contains no text, no words, no letters, no captions, no signs and no watermarks.`,
  )
  form.append('width', '1536')
  form.append('height', '640')

  const formRequest = new Response(form)
  const { image } = await env.AI.run('@cf/black-forest-labs/flux-2-klein-9b', {
    multipart: {
      body: formRequest.body,
      contentType: formRequest.headers.get('content-type'),
    },
  })

  if (!image) {
    throw new Error('Image generation returned no image')
  }
  const dataUri = `data:image/jpeg;base64,${image}`

  // Prepare upload parameters
  const timestamp = Math.floor(Date.now() / 1000)
  const uploadParams = {
    timestamp: timestamp,
    public_id: 'menuvandedag',
    folder: 'budamenu',
    overwrite: true,
  }

  // Create signature for authentication
  const excludedParams = ['file', 'cloud_name', 'resource_type', 'api_key']
  const sortedParams = Object.keys(uploadParams)
    .filter((key) => !excludedParams.includes(key))
    .sort()
    .map((key) => `${key}=${uploadParams[key]}`)
    .join('&')

  const signatureString = `${sortedParams}${CLOUDINARY_API_SECRET}`
  const signature = await crypto.subtle.digest(
    'SHA-1',
    new TextEncoder().encode(signatureString),
  )
  const signatureHex = Array.from(new Uint8Array(signature))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')

  // Upload to Cloudinary
  const formData = new FormData()
  formData.append('file', dataUri)
  formData.append('api_key', CLOUDINARY_API_KEY)
  formData.append('signature', signatureHex)

  // Add all upload parameters to form data
  Object.entries(uploadParams).forEach(([key, value]) => {
    formData.append(key, value)
  })

  const cloudinaryResponse = await fetch(
    `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/image/upload`,
    {
      method: 'POST',
      body: formData,
    },
  )

  if (!cloudinaryResponse.ok) {
    throw new Error(
      `Cloudinary upload failed: ${cloudinaryResponse.statusText}`,
    )
  }

  const result = await cloudinaryResponse.json()
  return result.url
}

export { generateImage }
