import { chromium } from 'playwright-core'
import { execSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
const log = (...a) => console.log(...a)
const url = execSync('grep -o "https://192[^ ]*otp=[a-z-]*" /var/log/agentbox-install.log | head -1').toString().trim().replace(/192\.168\.\d+\.\d+/, '127.0.0.1')
const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] })
const c = await b.newContext({ ignoreHTTPSErrors: true, locale: 'de-DE', viewport: { width: 1280, height: 800 } })
const p = await c.newPage()
const errs = []
p.on('pageerror', (e) => errs.push(e.message)); p.on('dialog', (d) => d.accept())
const shot = (n) => p.screenshot({ path: `/root/check/${n}.jpg`, type: 'jpeg', quality: 50 })
const seen = async (n) => { await shot(n); log(`## ${n}`, new URL(p.url()).pathname + new URL(p.url()).search, '\n', (await p.evaluate(() => document.body.innerText)).replace(/\s*\n\s*/g, ' | ').slice(0, 900)) }
try {
  await p.goto(url); await p.fill('#name', 'Test Person'); await p.fill('#email', 'test@example.com')
  const pw = randomBytes(18).toString('base64url')
  await p.fill('#password', pw); await seen('1-claim')
  await p.click('button[type=submit]'); await p.waitForTimeout(12000); await seen('2-after-claim')
  await p.waitForTimeout(5000); await seen('3-intro')
  await p.goto('https://127.0.0.1:8443/hermes/setup?intro=seen'); await p.waitForTimeout(8000); await seen('4-chat')
  for (let i = 0; i < 9; i++) {
    const l = p.getByRole('button', { name: 'Später', exact: true }).last()
    if (!(await l.isVisible().catch(() => false))) break
    await l.click(); await p.waitForTimeout(7000)
  }
  await seen('5-end')
  await p.goto('https://127.0.0.1:8443/hermes/'); await p.waitForTimeout(6000); await p.keyboard.press('Escape'); await p.waitForTimeout(1000); await seen('6-board')
  await p.getByRole('button', { name: 'Einstellungen' }).first().click(); await p.waitForTimeout(3000); await seen('7-settings')
  log('cloud links:', await p.evaluate(() => [...document.querySelectorAll('a')].map((a) => a.href).filter((h) => !h.startsWith(location.origin))))
  log('verwalten:', await p.getByText('verwalten').count())
} catch (e) { log('ERR', e.message.slice(0, 600)); await shot('err') }
log('page errors', errs); await b.close()
