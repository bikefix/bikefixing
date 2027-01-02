import SimpleIDB from '../simpleIDB.js'
import localFirst from '../localFirst.js'

export function getPublicShops(app, cb = () => {}) {
    let unsub = null
    let cancelled = false

    SimpleIDB.get('shop_public')
      .then((cached) => {
        if (!cancelled && Array.isArray(cached) && cached.length > 0 && cb) {
          cb(cached)
        }
      })
      .catch(() => {})

    import('../sync/firebaseClient.js')
      .then(({ getFirestoreDbAsync }) => getFirestoreDbAsync())
      .then((db) => {
        if (cancelled || !db) return
        app.fs = db
        unsub = db.collection('shop_public').onSnapshot(
          (snapshot) => {
            if (cancelled) return
            const rawShops = []
            snapshot.forEach((doc) => {
              const d = doc.data() || {}
              if (d.shopId || doc.id) {
                rawShops.push({ shopId: doc.id, ...d })
              }
            })
            Promise.all(
              rawShops.map((shop) =>
                shop.chunked && typeof localFirst.hydratePublicShopBundle === 'function'
                  ? localFirst.hydratePublicShopBundle(shop, db).catch(() => shop)
                  : Promise.resolve(shop)
              )
            ).then((shops) => {
              SimpleIDB.set('shop_public', shops).catch(() => {})
              if (!cancelled && cb) cb(shops)
            })
          },
          () => {
            // Offline or permission fallback
          }
        )
      })
      .catch(() => {
        // Offline or unit-test fallback
      })

    return () => {
      cancelled = true
      if (typeof unsub === 'function') unsub()
    }
}
