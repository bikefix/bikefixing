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

    cy.get('[data-testid="active-role-badge"]').should('contain', 'Bike Shop Mode')

    // Create a local job
    cy.get('[data-testid="btn-new-job"]').click()
    cy.get('#new-bike-make').type('Brompton')
    cy.get('#new-bike-model').type('P Line')
    cy.get('#new-customer-name').type('Alex')
    cy.get('[data-testid="btn-save-new-job"]').click()

    cy.get('[data-testid="jobs-list"]').should('contain', 'Brompton P Line')
    cy.get('[data-testid="jobs-list"]').should('contain', 'Alex')
  })
})
