describe('Local-First Bikefix Jobs & Role Onboarding', () => {
  beforeEach(() => {
    cy.clearLocalStorage()
  })

  it('asks first-time visitors on /jobs if they are a Bike Shop or a Customer and works locally', () => {
    cy.visit('/jobs')
    cy.get('[data-testid="role-onboarding"]').should('be.visible')
    cy.contains("I'm a Bike Shop").should('be.visible')
    cy.contains("I'm a Customer").should('be.visible')

    cy.get('#onboarding-display-name').type('Bikefix London')
    cy.get('#btn-choose-shop').click()

    cy.get('[data-testid="active-role-badge"]').should('contain', 'Bike Shop Owner Mode')

    // Create a local job
    cy.get('[data-testid="btn-new-job"]').click()
    cy.get('#new-bike-make').type('Brompton')
    cy.get('#new-bike-model').type('P Line')
    cy.get('#new-customer-name').type('Alex')
    cy.get('[data-testid="btn-save-new-job"]').click()

    cy.get('[data-testid="jobs-list"]').should('contain', 'Brompton P Line')
    cy.get('[data-testid="jobs-list"]').should('contain', 'Alex')
  })

  it('allows a Customer to add a bike with a history of services and share it with a Bike Shop Owner via local Firestore', () => {
    // 1. Customer opens /jobs (connected to local Firestore Emulator via ?emulator=1)
    cy.visit('/jobs?emulator=1', {
      onBeforeLoad(win) {
        win.localStorage.setItem('bikefix_use_firestore_emulator', 'true')
      }
    })

    // Choose Customer role
    cy.get('#onboarding-display-name').type('Alice Customer')
    cy.get('#btn-choose-customer').click()
    cy.get('[data-testid="active-role-badge"]').should('contain', 'Customer Mode (Alice Customer)')

    // 2. Customer adds a reusable bike
    cy.get('[data-testid="btn-add-bike"]').click()
    cy.get('#bike-form-make').type('Brompton')
    cy.get('#bike-form-model').type('C Line Explore')
    cy.get('#bike-form-notes').type('6-speed, Schwalbe Marathon tyres')
    cy.get('[data-testid="btn-save-bike"]').click()

    cy.get('[data-testid="bikes-list-section"]').should('contain', 'Brompton C Line Explore')

    // 3. Customer adds a history of past services to the bike
    cy.get('[data-action="toggle-bike-history"]').first().click()
    cy.get('[id^="bh-title-"]').type('Replaced chain & rear sprocket')
    cy.get('[id^="bh-notes-"]').type('Soho Cycles - 1200 miles')
    cy.get('[data-action="add-bike-history"]').click()

    cy.get('[data-testid="bikes-list-section"]').should('contain', 'Replaced chain & rear sprocket')
    cy.get('[data-testid="bikes-list-section"]').should('contain', 'Soho Cycles - 1200 miles')

    // Add a second service history entry
    cy.get('[id^="bh-title-"]').type('Rear brake cable & pads')
    cy.get('[id^="bh-notes-"]').type('Camden Workshop')
    cy.get('[data-action="add-bike-history"]').click()
    cy.get('[data-testid="bikes-list-section"]').should('contain', 'Rear brake cable & pads')

    // 4. Customer books a new repair job for this bike
    cy.get('[data-action="new-job-for-bike"]').first().click()
    cy.get('#new-service-title').type('Hub gear cable adjustment')
    cy.get('#new-job-notes').type('3-speed hub slipping in 2nd gear')
    cy.get('[data-testid="btn-save-new-job"]').click()

    cy.get('[data-testid="jobs-list"]').should('contain', 'Brompton C Line Explore')
    cy.get('[data-testid="jobs-list"]').should('contain', 'Hub gear cable adjustment')

    // 5. Customer shares the job (with bike & service history) with the Bike Shop Owner via Firestore
    cy.get('[data-action="share-job"]').first().click()
    cy.get('[data-testid="share-job-modal"]').should('be.visible')

    cy.get('#share-editor-url')
      .invoke('val')
      .then((editorShareUrl) => {
        expect(String(editorShareUrl)).to.include('#share?col=')
        expect(String(editorShareUrl)).to.include('pwd=')

        // Wait briefly so async Firestore emulator upload finishes
        cy.wait(800)

        // 6. Simulate a completely separate Bike Shop Owner device (clear localStorage)
        cy.clearLocalStorage()
        cy.visit('/jobs?emulator=1', {
          onBeforeLoad(win) {
            win.localStorage.setItem('bikefix_use_firestore_emulator', 'true')
          }
        })

        // Choose Bike Shop Owner role on the second device
        cy.get('#onboarding-display-name').type('Camden Bikefix')
        cy.get('#btn-choose-shop').click()
        cy.get('[data-testid="active-role-badge"]').should(
          'contain',
          'Bike Shop Owner Mode (Camden Bikefix)'
        )

        // Bike Shop Owner imports the Customer's shared link from local Firestore
        cy.get('#btn-toggle-import').click()
        cy.get('#import-share-link').type(String(editorShareUrl))
        cy.get('#btn-confirm-import').click()

        // 7. Verify the Bike Shop Owner receives the job, the bike, and the full history of services
        cy.get('[data-testid="status-banner"]', { timeout: 10000 }).should(
          'contain',
          'Verified and imported shared job'
        )
        cy.get('[data-testid="jobs-list"]').should('contain', 'Brompton C Line Explore')
        cy.get('[data-testid="bikes-list-section"]').should('contain', 'Brompton C Line Explore')

        // Expand Bike History on the Bike Shop Owner's device and verify both past services arrived
        cy.get('[data-action="toggle-bike-history"]').first().click()
        cy.get('[data-testid="bikes-list-section"]').should(
          'contain',
          'Replaced chain & rear sprocket'
        )
        cy.get('[data-testid="bikes-list-section"]').should('contain', 'Rear brake cable & pads')
      })
  })
})
