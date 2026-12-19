const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

function loadMain(nodeEnv = 'production', env = {}, platform = 'win32') {
  const opened = []
  const appEvents = new Map()
  let windowOpenHandler
  let willNavigateHandler
  let willRedirectHandler
  let failLoadHandler
  let loadedUrl = ''
  let quitCount = 0

  class BrowserWindow {
    static getAllWindows() {
      return []
    }

    constructor() {
      this.webContents = {
        getURL: () => loadedUrl,
        on: (event, handler) => {
          if (event === 'will-navigate') willNavigateHandler = handler
          if (event === 'will-redirect') willRedirectHandler = handler
          if (event === 'did-fail-load') failLoadHandler = handler
        },
        setWindowOpenHandler: (handler) => {
          windowOpenHandler = handler
        },
      }
    }

    once(event, handler) {
      if (event === 'ready-to-show') handler()
    }

    show() {}

    loadURL(url) {
      loadedUrl = url
    }
  }

  const electron = {
    app: {
      name: 'TCF Canada',
      on: (event, handler) => appEvents.set(event, handler),
      quit() {
        quitCount += 1
      },
      whenReady: () => ({ then: (handler) => handler() }),
      setName() {},
      getVersion: () => '0.1.0',
      setAboutPanelOptions() {},
    },
    BrowserWindow,
    Menu: {
      buildFromTemplate: (template) => template,
      setApplicationMenu() {},
    },
    shell: {
      openExternal: (url) => {
        opened.push(url)
        return Promise.resolve()
      },
    },
  }
  const source = readFileSync(path.join(__dirname, 'main.cjs'), 'utf8')
  vm.runInNewContext(source, {
    URL,
    console,
    __dirname: path.join(__dirname),
    process: {
      env: { NODE_ENV: nodeEnv, ...env },
      platform,
    },
    require: (id) => {
      if (id === 'electron') return electron
      if (id === 'node:path') return path
      throw new Error(`Unexpected require: ${id}`)
    },
  })

  return {
    appEvents,
    getLoadedUrl: () => loadedUrl,
    getQuitCount: () => quitCount,
    opened,
    triggerNavigation: (url) => {
      const event = {
        prevented: false,
        preventDefault() {
          this.prevented = true
        },
      }
      willNavigateHandler(event, url)
      return event
    },
    triggerRedirect: (url) => {
      const event = {
        prevented: false,
        preventDefault() {
          this.prevented = true
        },
      }
      willRedirectHandler(event, url)
      return event
    },
    triggerWindowOpen: (url) => windowOpenHandler({ url }),
    triggerFailLoad: ({ errorCode, validatedURL, isMainFrame }) => {
      failLoadHandler({}, errorCode, 'failed', validatedURL, isMainFrame)
    },
  }
}

test('external navigation only launches canonical HTTPS URLs', () => {
  const harness = loadMain('production')

  assert.equal(harness.triggerWindowOpen('https://example.com/docs').action, 'deny')
  assert.deepEqual(harness.opened, ['https://example.com/docs'])

  for (const unsafe of [
    'http://example.com',
    'file:///C:/Windows/System32/calc.exe',
    'custom-protocol://launch',
    'https://user:secret@example.com/',
    'http://127.0.0.1:3000/',
  ]) {
    assert.equal(harness.triggerWindowOpen(unsafe).action, 'deny')
  }
  assert.deepEqual(harness.opened, ['https://example.com/docs'])
})

test('owned HTTPS hosts stay inside the shell', () => {
  const harness = loadMain('production')
  assert.equal(harness.triggerWindowOpen('https://learn.tcfca.cn/path').action, 'allow')
  assert.equal(harness.triggerWindowOpen('http://learn.tcfca.cn/path').action, 'deny')
  assert.equal(harness.triggerWindowOpen('custom-protocol://learn.tcfca.cn/path').action, 'deny')
  assert.deepEqual(harness.opened, [])
})

test('unsafe top-level navigation is blocked without launching a protocol handler', () => {
  const harness = loadMain('production')
  const custom = harness.triggerNavigation('custom-protocol://launch')
  assert.equal(custom.prevented, true)
  assert.deepEqual(harness.opened, [])

  const customOwnedHost = harness.triggerNavigation('custom-protocol://learn.tcfca.cn/path')
  assert.equal(customOwnedHost.prevented, true)
  assert.deepEqual(harness.opened, [])

  const malformed = harness.triggerNavigation('not a valid absolute URL')
  assert.equal(malformed.prevented, true)
  assert.deepEqual(harness.opened, [])

  const external = harness.triggerNavigation('https://example.com/path')
  assert.equal(external.prevented, true)
  assert.deepEqual(harness.opened, ['https://example.com/path'])
})

test('cross-origin redirects use the same navigation guard', () => {
  const harness = loadMain('production')

  const external = harness.triggerRedirect('https://example.com/redirected')
  assert.equal(external.prevented, true)
  assert.deepEqual(harness.opened, ['https://example.com/redirected'])

  const unsafe = harness.triggerRedirect('file:///C:/Windows/System32/calc.exe')
  assert.equal(unsafe.prevented, true)
  assert.deepEqual(harness.opened, ['https://example.com/redirected'])
})

test('HTTP loopback is only available for an explicit development URL', () => {
  const production = loadMain('production', {
    DESKTOP_SITE_URL: 'http://localhost:3000/',
  })
  assert.equal(production.getLoadedUrl(), 'https://tcfca.cn/')
  production.triggerWindowOpen('http://localhost:3000/debug')
  assert.deepEqual(production.opened, [])

  const development = loadMain('development', {
    DESKTOP_SITE_URL: 'http://localhost:3000/',
  })
  assert.equal(development.getLoadedUrl(), 'http://localhost:3000/')
  development.triggerWindowOpen('http://localhost:3000/debug')
  assert.deepEqual(development.opened, ['http://localhost:3000/debug'])
})

test('a failed main-frame load opens the offline player once', () => {
  const harness = loadMain('production')
  assert.equal(harness.getLoadedUrl(), 'https://tcfca.cn/')

  harness.triggerFailLoad({
    errorCode: -106,
    validatedURL: 'https://tcfca.cn/',
    isMainFrame: false,
  })
  assert.equal(harness.getLoadedUrl(), 'https://tcfca.cn/')

  harness.triggerFailLoad({
    errorCode: -106,
    validatedURL: 'https://tcfca.cn/',
    isMainFrame: true,
  })
  assert.equal(harness.getLoadedUrl(), 'https://tcfca.cn/offline-app.html')

  harness.triggerFailLoad({
    errorCode: -106,
    validatedURL: 'https://tcfca.cn/offline-app.html',
    isMainFrame: true,
  })
  assert.equal(harness.getLoadedUrl(), 'https://tcfca.cn/offline-app.html')
})

test('macOS keeps the process alive after the last window closes', () => {
  const mac = loadMain('production', {}, 'darwin')
  mac.appEvents.get('window-all-closed')()
  assert.equal(mac.getQuitCount(), 0)
  assert.equal(typeof mac.appEvents.get('activate'), 'function')

  const windows = loadMain('production')
  windows.appEvents.get('window-all-closed')()
  assert.equal(windows.getQuitCount(), 1)
})

test('desktop start URL rejects credentials and non-web protocols', () => {
  assert.equal(
    loadMain('production', { DESKTOP_SITE_URL: 'https://user:secret@example.com/' }).getLoadedUrl(),
    'https://tcfca.cn/',
  )
  assert.equal(
    loadMain('production', { DESKTOP_SITE_URL: 'file:///C:/Windows/System32/calc.exe' }).getLoadedUrl(),
    'https://tcfca.cn/',
  )
})
