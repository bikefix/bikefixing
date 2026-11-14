import firebase from 'firebase/compat/app'
import 'firebase/compat/auth'
import * as firebaseui from 'firebaseui'
import 'firebaseui/dist/firebaseui.css'

export function renderLoginView(container, app) {
  const wrapper = document.createElement('div')
  wrapper.className = 'login-view'
  container.appendChild(wrapper)

  let unsubscribeAuth = null

  function initFirebaseUI() {
    const authContainer = wrapper.querySelector('#firebaseui-auth-container')
    if (!authContainer) return

    const ui =
      firebaseui.auth.AuthUI.getInstance() || new firebaseui.auth.AuthUI(firebase.auth())
    let path = window.location.pathname
    if (path === '/login') {
      path = '/'
    }

    ui.start(authContainer, {
      signInOptions: [
        firebase.auth.EmailAuthProvider.PROVIDER_ID,
        firebase.auth.GoogleAuthProvider.PROVIDER_ID,
        firebase.auth.PhoneAuthProvider.PROVIDER_ID
      ],
      signInSuccessUrl: path,
      signInFlow: 'popup',
      tosUrl: '/',
      privacyPolicyUrl: '/'
    })
  }

  function updateUI(currentUser) {
    wrapper.innerHTML = ''
    if (!currentUser) {
      const authDiv = document.createElement('div')
      authDiv.id = 'firebaseui-auth-container'
      wrapper.appendChild(authDiv)
      initFirebaseUI()
    } else {
      const infoDiv = document.createElement('div')
      infoDiv.className = 'logged-in-info'
      const displayName =
        currentUser.displayName || (app?.user && app.user.displayName) || currentUser.email || 'User'

      const textSpan = document.createElement('span')
      textSpan.textContent = `You are logged in as ${displayName} `
      infoDiv.appendChild(textSpan)

      const logoutBtn = document.createElement('button')
      logoutBtn.type = 'button'
      logoutBtn.className = 'btn btn-secondary'
      logoutBtn.textContent = 'Logout'
      logoutBtn.addEventListener('click', () => {
        firebase
          .auth()
          .signOut()
          .then(() => {
            console.log('logged out')
            if (app) app.user = false
            updateUI(null)
          })
      })
      infoDiv.appendChild(logoutBtn)
      wrapper.appendChild(infoDiv)
    }
  }

  const initialUser = firebase.auth().currentUser
  updateUI(initialUser)

  unsubscribeAuth = firebase.auth().onAuthStateChanged((user) => {
    if (user) {
      console.log('logged in', user)
      if (app) app.user = user
      updateUI(user)
    }
  })

  return () => {
    if (unsubscribeAuth) unsubscribeAuth()
  }
}
