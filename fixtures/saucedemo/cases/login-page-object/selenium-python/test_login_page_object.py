from selenium import webdriver
from selenium.webdriver.common.by import By


class LoginPage:
    def __init__(self, driver):
        self.driver = driver

    def login(self, user, password):
        self.driver.find_element(By.ID, "user-name").send_keys(user)
        self.driver.find_element(By.CSS_SELECTOR, '[data-test="password"]').send_keys(password)
        self.driver.find_element(By.ID, "login-button").click()


class TestLoginPageObject:
    def setup_method(self):
        self.driver = webdriver.Chrome()
        self.driver.get("https://www.saucedemo.com/")

    def teardown_method(self):
        self.driver.quit()

    def test_logs_in_with_the_page_object(self):
        login_page = LoginPage(self.driver)
        login_page.login("standard_user", "secret_sauce")
        assert "/inventory.html" in self.driver.current_url
        assert self.driver.find_element(By.CSS_SELECTOR, '[data-test="title"]').text == "Products"
