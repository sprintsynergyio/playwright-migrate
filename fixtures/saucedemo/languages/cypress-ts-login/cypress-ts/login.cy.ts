Cypress.Commands.add('login', (user: string, password: string): void => {
  cy.get<HTMLElement>('[data-test="username"]').type(user);
  cy.get<HTMLElement>('[data-test="password"]').type(password);
  cy.get<HTMLElement>('[data-test="login-button"]').click();
});

describe('Login', (): void => {
  beforeEach((): void => {
    cy.visit('https://www.saucedemo.com/');
  });

  it('logs in with the standard user', (): void => {
    cy.login('standard_user', 'secret_sauce');
    cy.url().should('include', '/inventory.html');
    cy.get<HTMLElement>('[data-test="title"]').should('have.text', 'Products');
  });
});
