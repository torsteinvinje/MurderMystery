// Evidence photos ("Last opp bilde"): shrink the photo in the browser, upload
// it to the public `evidence` bucket in Supabase Storage, and hand back its
// https address — which is then saved in the evidence's image_url exactly as
// a pasted link would be. Nothing else in the app has to know about Storage.
//
// Why shrink first: a phone photo is 3–8 MB, the party wifi is bad, and the
// TV doesn't need more than ~1600 px. Re-drawing the photo on a canvas and
// saving it as JPEG also drops the hidden EXIF data — including the GPS
// position of where the photo was taken — which has no business on the web.
//
// Security model (see supabase/migrations/00026_evidence_images.sql):
//   • Only logged-in accounts can upload, and only into a folder named after
//     their own user id. The bucket only accepts images, max 5 MB.
//   • The bucket is public-read, so the TV and the guests' phones can show
//     the picture. Each file gets a random name, so a picture of a clue that
//     hasn't been revealed yet can't be guessed — it only becomes visible to
//     guests through the RPCs, the moment the host reveals that clue.
import { supabase } from './supabase.js'

const BUCKET = 'evidence'
const MAX_SIDE = 1600 // px, longest side
const QUALITY = 0.85

export async function uploadEvidenceImage(file) {
  if (!file || !String(file.type).startsWith('image/')) {
    throw new Error('Velg et bilde (jpg eller png).')
  }

  const { data } = await supabase.auth.getSession()
  const userId = data.session?.user?.id
  if (!userId) throw new Error('Logg inn på kontoen din for å laste opp bilder.')

  const blob = await shrinkToJpeg(file)
  const path = `${userId}/${crypto.randomUUID()}.jpg`
  const { error } = await supabase.storage
    .from(BUCKET)
    .upload(path, blob, { contentType: 'image/jpeg', upsert: false })
  if (error) {
    throw new Error(
      /bucket not found/i.test(error.message)
        ? 'Bildelagringen er ikke satt opp ennå (migrasjon 00026 mangler i databasen).'
        : `Opplastingen feilet: ${error.message}`
    )
  }
  return supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl
}

// Draw the photo onto a canvas no larger than MAX_SIDE and export a JPEG.
// Modern browsers apply the photo's rotation (EXIF orientation) when drawing
// an <img>, so the result is the right way up.
async function shrinkToJpeg(file) {
  const img = await loadImage(file)
  const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(img.naturalWidth * scale)
  canvas.height = Math.round(img.naturalHeight * scale)
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height)
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Klarte ikke å lagre bildet.'))),
      'image/jpeg',
      QUALITY
    )
  )
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('Klarte ikke å lese bildet — prøv et jpg- eller png-bilde.'))
    }
    img.src = url
  })
}

// Wire every «Last opp bilde» picker inside `root`. Each one sits in an
// evidence form that has an `image_url` field: after a successful upload the
// address is put in that field and the form is submitted, so the view's own
// save handler stores it (one tap, no separate «Lagre» needed).
export function wireEvidenceUploads(root) {
  root.querySelectorAll('input[type="file"][data-upload-image]').forEach((input) => {
    input.addEventListener('change', async () => {
      const form = input.closest('form')
      const status = form?.querySelector('[data-upload-status]')
      const file = input.files?.[0]
      if (!form || !file) return

      input.disabled = true
      if (status) status.textContent = 'Laster opp bildet …'
      try {
        form.elements.image_url.value = await uploadEvidenceImage(file)
        if (status) status.textContent = 'Bildet er lastet opp — lagrer …'
        form.requestSubmit()
      } catch (err) {
        if (status) status.textContent = err.message
        input.disabled = false
        input.value = ''
      }
    })
  })
}

// The picker markup, shared by the studio and the host view.
export function uploadField() {
  return `
    <label>Last opp bilde</label>
    <input type="file" accept="image/*" data-upload-image />
    <p class="hint" data-upload-status>Ta et bilde eller velg et fra telefonen. Det lagres med en gang.</p>`
}
