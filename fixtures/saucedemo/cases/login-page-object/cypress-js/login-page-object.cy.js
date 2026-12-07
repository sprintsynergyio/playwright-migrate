Cypress.Commands.add('login', (user, password) => {
  cy.get('[data-test="username"]').type(user);
  cy.get('[data-test="password"]').type(password);
  cy.get('[data-test="login-button"]').click();
});

describe('Login', () => {
  beforeEach(() => {
    cy.visit('https://www.saucedemo.com/');
  });

  it('logs in with the page object', () => {
    cy.login('standard_user', 'secret_sauce');
    cy.url().should('include', '/inventory.html');
    cy.get('[data-test="title"]').should('have.text', 'Products');
  });
});
