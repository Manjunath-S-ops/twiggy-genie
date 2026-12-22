import { chromium } from 'playwright-core'
import { strict as assert } from 'node:assert'
import { mkdirSync } from 'node:fs'
import { harness } from './harness.js'

const h = await harness({ step: 2200 })
mkdirSync('.runtime', { recursive: true })
const browser = await chromium.launch({
  channel: process.env.BROWSER_CHANNEL || 'chrome',
  headless: true
})
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(7000)
  const errors = []
  page.on('pageerror', (e) => {
    errors.push(e.message)
    console.log('JS', e.message)
  })
  page.on('console', (m) => {
    if (m.type() === 'error') console.log(m.text())
  })
  await page.goto(h.url)
  await page.locator('#prefs b').first().waitFor()
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: '.runtime/home.png' })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: '.runtime/mobile.png' })
  await page.locator('.cards button').first().click()
  const yes = page.getByRole('button', { name: 'Yes', exact: true })
  await yes.waitFor()
  await page.locator('#mobile-cart').click()
  await page.locator('#close-cart').click()
  await page.setViewportSize({ width: 1366, height: 768 })
  await page.locator('summary').first().click()
  await page.screenshot({ path: '.runtime/preview.png' })
  await yes.click()
  await page.getByText('Order placed!', { exact: false }).waitFor()
  await page.locator('.live').first().waitFor()
  await page.locator('.orders').click()
  await page.locator('#history .order').first().waitFor()
  await page.locator('button[data-action=close]').click()
  await page.locator('.edit').click()
  await page.locator('input[name=budget]').fill('800')
  await page.locator('#preferences button.primary').click()
  await page.getByText('₹800', { exact: true }).waitFor()
  await page.locator('#account').click()
  await page.locator('button[data-action=signup]').click()
  await page.locator('#signup input[name=email]').fill('demo@example.com')
  await page.locator('#signup input[name=password]').fill('Test-only-demo')
  await page.locator('#signup .primary').click()
  await page.locator('#account span').getByText('demo', { exact: true }).waitFor()
  await page.getByText('₹800', { exact: true }).waitFor()
  await page.locator('#account').click()
  await page.locator('button[data-action=logout]').click()
  await page.locator('#account span').getByText('Sign in', { exact: true }).waitFor()
  assert.deepEqual(errors, [])
  console.log('Desktop, mobile cart, preview, placement, SSE, history and preferences passed.')
} finally {
  await browser.close()
  h.close()
}
