import firebase from 'firebase/compat/app'
import 'firebase/compat/auth'
import * as firebaseui from 'firebaseui'
import 'firebaseui/dist/firebaseui.css'

export function renderJobsView(container) {
  const authDiv = document.createElement('div')
  authDiv.id = 'firebaseui-auth-container'
  authDiv.innerHTML = '<h1>login</h1>'
  container.appendChild(authDiv)

  const ui =
    firebaseui.auth.AuthUI.getInstance() || new firebaseui.auth.AuthUI(firebase.auth())
  ui.start(authDiv, {
    signInOptions: [
      firebase.auth.EmailAuthProvider.PROVIDER_ID,
      firebase.auth.GoogleAuthProvider.PROVIDER_ID,
      firebase.auth.PhoneAuthProvider.PROVIDER_ID
    ],
    signInSuccessUrl: '/',
    signInFlow: 'popup',
    tosUrl: '/',
    privacyPolicyUrl: '/'
  })
}
