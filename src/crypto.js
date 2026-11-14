function importKey(keyAsJson, cb) {
  const key = JSON.parse(keyAsJson)
  const hard = key.hard ? new RegExp(key.hard, 'g') : ''

  return window.crypto.subtle
    .importKey('jwk', key, { name: 'ECDSA', namedCurve: 'P-256' }, false, key.key_ops)
    .then((importedKey) => cb(importedKey, hard))
    .catch((e) => {
      console.error(e)
    })
}

function str2ab(str) {
  const buf = new ArrayBuffer(str.length * 2)
  const bufView = new Uint16Array(buf)
  for (let i = 0, strLen = str.length; i < strLen; i++) {
    bufView[i] = str.charCodeAt(i)
  }
  return buf
}

function arrayToBase64String(ab) {
  const bytes = new Uint8Array(ab)
  let binary = ''
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return window.btoa(binary)
}

function base64ToArrayBuffer(s) {
  const asciiString = window.atob(s)
  return Uint8Array.from(asciiString, (char) => char.charCodeAt(0))
}

export function sign(string, privateKey, cb = console.log) {
  const data = str2ab(string)

  return importKey(privateKey, (key, regx) => {
    const algo = { name: 'ECDSA', hash: { name: 'SHA-256' } }
    if (!regx) {
      return window.crypto.subtle
        .sign(algo, key, data)
        .then((signature) => cb(arrayToBase64String(signature)))
        .catch((e) => {
          console.error(e)
        })
    } else {
      const doWork = () =>
        window.crypto.subtle.sign(algo, key, data).then((signature) => {
          const sig = arrayToBase64String(signature)
          return regx.test(sig) ? cb(sig) : doWork()
        })
      return doWork()
    }
  })
}

function exportKey(key, cb = console.log) {
  return window.crypto.subtle
    .exportKey('jwk', key)
    .then((keydata) => {
      const serialized = JSON.stringify(keydata)
      cb(serialized)
      return serialized
    })
    .catch((err) => {
      console.error(err)
    })
}

export function generate(privateKeyCB, publicKeyCB) {
  const keys = {}
  return window.crypto.subtle
    .generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    .then((key) =>
      exportKey(key.privateKey, privateKeyCB)
        .then((privateKey) => {
          keys.privateKey = privateKey
          return exportKey(key.publicKey, publicKeyCB).then((publicKey) => {
            keys.publicKey = publicKey
          })
        })
        .then(() => keys)
    )
    .catch((e) => {
      console.error(e)
    })
}

export function verify(string, signature, publicKey, cb = console.log) {
  const data = str2ab(string)
  return importKey(publicKey, (key) => {
    return window.crypto.subtle
      .verify({ name: 'ECDSA', hash: { name: 'SHA-256' } }, key, base64ToArrayBuffer(signature), data)
      .then((isValid) => cb(isValid))
      .catch((e) => {
        console.error(e)
      })
  })
}

export async function sha256(str) {
  const buffer = new TextEncoder().encode(str)
  const hash = await window.crypto.subtle.digest('SHA-256', buffer)
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

async function getKeys(cb = console.log) {
  if (!localStorage.prvKey) {
    await generate(
      (p) => {
        localStorage.prvKey = p
      },
      (p) => {
        localStorage.pubKey = p
      }
    )
    cb(localStorage.prvKey, localStorage.pubKey)
  }
  const { prvKey, pubKey } = localStorage
  return { prvKey, pubKey }
}

export async function getSig(signThis, cb) {
  if (typeof localStorage === 'undefined') {
    console.log('no localStorage')
    return
  }
  const keys = await getKeys()
  const payload = typeof signThis === 'string' ? signThis : JSON.stringify(signThis)
  return sign(payload, keys.prvKey, cb)
}
