import { execFile } from 'node:child_process';

const DEFAULT_THROTTLE_MS = 5000;

/**
 * Build injection-safe OS notification command using env vars instead of shell interpolation.
 */
export function buildNotificationCommand({ platform = process.platform, title = 'Oh-My-Agy', body = '' } = {}) {
  const envPatch = {
    OMA_NOTIFY_TITLE: String(title || 'Oh-My-Agy').slice(0, 120),
    OMA_NOTIFY_BODY: String(body || '').slice(0, 240)
  };

  if (platform === 'darwin') {
    return {
      bin: 'osascript',
      args: [
        '-e',
        'display notification (system attribute "OMA_NOTIFY_BODY") with title (system attribute "OMA_NOTIFY_TITLE")'
      ],
      envPatch
    };
  }

  if (platform === 'win32') {
    const psScript = [
      "$ErrorActionPreference = 'SilentlyContinue';",
      '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null;',
      '$t = [System.Security.SecurityElement]::Escape($env:OMA_NOTIFY_TITLE);',
      '$b = [System.Security.SecurityElement]::Escape($env:OMA_NOTIFY_BODY);',
      '$xml = New-Object Windows.Data.Xml.Dom.XmlDocument;',
      '$xml.LoadXml("<toast><visual><binding template=`"ToastText02`"><text id=`"1`">$t</text><text id=`"2`">$b</text></binding></visual></toast>");',
      '$toast = [Windows.UI.Notifications.ToastNotification]::new($xml);',
      "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Oh-My-Agy').Show($toast)"
    ].join(' ');
    return {
      bin: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-Command', psScript],
      envPatch
    };
  }

  return null;
}

function defaultRunner(bin, args, envPatch) {
  return new Promise((resolve) => {
    execFile(
      bin,
      args,
      { env: { ...process.env, ...envPatch }, timeout: 3000 },
      () => resolve()
    );
  });
}

/**
 * Cross-platform desktop notification service with per-conversation throttling.
 */
export class NotificationService {
  constructor({
    platform = process.platform,
    throttleMs = DEFAULT_THROTTLE_MS,
    runner = defaultRunner,
    nowFn = () => Date.now()
  } = {}) {
    this.platform = platform;
    this.throttleMs = throttleMs;
    this.runner = runner;
    this.nowFn = nowFn;
    this.lastSentByConv = new Map();
  }

  async notify({ convId = 'global', title, body, enabled = true } = {}) {
    if (!enabled) return false;
    const now = this.nowFn();
    const last = this.lastSentByConv.get(convId) ?? -Infinity;
    if (now - last < this.throttleMs) return false;

    const cmd = buildNotificationCommand({ platform: this.platform, title, body });
    if (!cmd) return false;

    this.lastSentByConv.set(convId, now);
    try {
      await this.runner(cmd.bin, cmd.args, cmd.envPatch);
      return true;
    } catch {
      return false;
    }
  }
}
