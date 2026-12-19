/**
 * Electron 薄壳：打开线上 Next 站点。
 * 首页加载失败时改开同域离线播放器，已下载的内容可以继续听。
 * 地址优先级：DESKTOP_SITE_URL > NEXT_PUBLIC_SITE_URL > CAP_SERVER_URL > 默认生产站
 */
const path = require('node:path')
const { app, BrowserWindow, Menu, shell } = require('electron')

const APP_NAME = 'TCF Canada'
const APP_ICON = path.join(__dirname, '..', 'public', 'icons', 'tcfca-512.png')

function isLoopbackHost(hostname) {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]'
}

function parseAllowedWebUrl(raw, { allowLoopbackHttp = false } = {}) {
  try {
    const parsed = new URL(raw)
    if (parsed.username || parsed.password) return null
    if (parsed.protocol === 'https:') return parsed
    if (
      allowLoopbackHttp &&
      process.env.NODE_ENV !== 'production' &&
      parsed.protocol === 'http:' &&
      isLoopbackHost(parsed.hostname)
    ) {
      return parsed
    }
  } catch {
    /* ignore */
  }
  return null
}

function resolveStartUrl() {
  const u =
    process.env.DESKTOP_SITE_URL?.trim() ||
    process.env.NEXT_PUBLIC_SITE_URL?.trim() ||
    process.env.CAP_SERVER_URL?.trim() ||
    'https://tcfca.cn'
  return parseAllowedWebUrl(u, { allowLoopbackHttp: true })?.href || 'https://tcfca.cn/'
}

function isInternalHost(hostname) {
  if (!hostname) return false
  return hostname === 'tcfca.cn' || hostname.endsWith('.tcfca.cn')
}

function isOwnedSiteUrl(parsed) {
  return (
    parsed.protocol === 'https:' &&
    !parsed.username &&
    !parsed.password &&
    isInternalHost(parsed.hostname)
  )
}

function offlinePlayerUrl(startUrl) {
  const parsed = parseAllowedWebUrl(startUrl)
  if (!parsed) return null
  const host = parsed.hostname.toLowerCase()
  if (host !== 'tcfca.cn' && host !== 'www.tcfca.cn') return null
  parsed.pathname = '/offline-app.html'
  parsed.search = ''
  parsed.hash = ''
  return parsed.href
}

function openExternalWebUrl(raw) {
  const parsed = parseAllowedWebUrl(raw, { allowLoopbackHttp: true })
  if (!parsed) return false
  Promise.resolve(shell.openExternal(parsed.href)).catch(() => undefined)
  return true
}

let mainWindow

function installAppMenu() {
  const isMac = process.platform === 'darwin'
  const template = [
    ...(isMac
      ? [{
          label: APP_NAME,
          submenu: [
            { role: 'about' },
            { type: 'separator' },
            { role: 'services' },
            { type: 'separator' },
            { role: 'hide' },
            { role: 'hideOthers' },
            { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit' },
          ],
        }]
      : []),
    {
      label: isMac ? 'Edit' : '编辑',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        ...(isMac
          ? [
              { role: 'pasteAndMatchStyle' },
              { role: 'delete' },
              { role: 'selectAll' },
            ]
          : [
              { role: 'delete' },
              { type: 'separator' },
              { role: 'selectAll' },
            ]),
      ],
    },
    {
      label: isMac ? 'View' : '显示',
      submenu: [
        { role: 'reload' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 960,
    minHeight: 640,
    title: APP_NAME,
    icon: APP_ICON,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  const startUrl = resolveStartUrl()
  const offlineUrl = offlinePlayerUrl(startUrl)
  let triedOfflineShell = false
  mainWindow.once('ready-to-show', () => {
    mainWindow.show()
  })
  mainWindow.webContents.on(
    'did-fail-load',
    (_event, errorCode, _description, validatedURL, isMainFrame) => {
      // -3 is ERR_ABORTED, fired when a newer navigation replaces this one.
      if (!isMainFrame || errorCode === -3 || triedOfflineShell || !offlineUrl) return
      let failedPath = ''
      try {
        failedPath = new URL(validatedURL).pathname
      } catch {
        return
      }
      if (failedPath === '/offline-app.html') return
      triedOfflineShell = true
      mainWindow.loadURL(offlineUrl)
    },
  )
  mainWindow.loadURL(startUrl)

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      if (isOwnedSiteUrl(new URL(url))) {
        return { action: 'allow' }
      }
    } catch {
      /* ignore */
    }
    openExternalWebUrl(url)
    return { action: 'deny' }
  })

  const guardNavigation = (event, url) => {
    try {
      const next = new URL(url)
      const cur = new URL(mainWindow.webContents.getURL())
      if (next.origin !== cur.origin && !isOwnedSiteUrl(next)) {
        event.preventDefault()
        openExternalWebUrl(url)
      }
    } catch {
      event.preventDefault()
    }
  }

  mainWindow.webContents.on('will-navigate', guardNavigation)
  mainWindow.webContents.on('will-redirect', guardNavigation)
}

app.setName(APP_NAME)
if (process.platform === 'darwin') {
  app.setAboutPanelOptions({
    applicationName: APP_NAME,
    applicationVersion: app.getVersion(),
    copyright: 'TCFCA',
  })
}

app.whenReady().then(() => {
  installAppMenu()
  createWindow()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow()
  }
})
