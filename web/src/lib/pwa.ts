import { useCallback, useEffect, useState } from 'react';

export type SwStatus = 'idle' | 'offline-ready' | 'update-available';

interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt(): Promise<void>;
}

interface LaunchQueueConsumerParams {
  files?: Array<{ getFile: () => Promise<File> }>;
}

declare global {
  interface Window {
    launchQueue?: {
      setConsumer: (consumer: (params: LaunchQueueConsumerParams) => void | Promise<void>) => void;
    };
  }
}

let deferredInstallPrompt: BeforeInstallPromptEvent | null = null;
let waitingWorker: ServiceWorker | null = null;
let currentSwStatus: SwStatus = 'idle';
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach(fn => fn());
}

function detectInstalled(): boolean {
  if (typeof window === 'undefined') return false;
  const standaloneMq = window.matchMedia?.('(display-mode: standalone)')?.matches;
  const wcoMq = window.matchMedia?.('(display-mode: window-controls-overlay)')?.matches;
  const iosStandalone = Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
  return Boolean(standaloneMq || wcoMq || iosStandalone);
}

let initialized = false;

export function initPwa(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    deferredInstallPrompt = e as BeforeInstallPromptEvent;
    emit();
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    emit();
  });

  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    const register = () => {
      navigator.serviceWorker
        .register('/sw.js', { scope: '/' })
        .then(reg => {
          const watchInstalling = (worker: ServiceWorker | null) => {
            if (!worker) return;
            worker.addEventListener('statechange', () => {
              if (worker.state === 'installed') {
                if (navigator.serviceWorker.controller) {
                  waitingWorker = worker;
                  currentSwStatus = 'update-available';
                } else {
                  currentSwStatus = 'offline-ready';
                }
                emit();
              } else if (worker.state === 'activated' && currentSwStatus === 'idle') {
                currentSwStatus = 'offline-ready';
                emit();
              }
            });
          };

          if (reg.waiting) {
            waitingWorker = reg.waiting;
            currentSwStatus = 'update-available';
            emit();
          } else if (reg.active) {
            currentSwStatus = 'offline-ready';
            emit();
          }

          if (reg.installing) {
            watchInstalling(reg.installing);
          }

          reg.addEventListener('updatefound', () => {
            watchInstalling(reg.installing);
          });
        })
        .catch(() => {
          // Graceful fallback if browser disables Service Workers (e.g. private browsing)
        });
    };

    if (document.readyState === 'complete') {
      register();
    } else {
      window.addEventListener('load', register, { once: true });
    }
  }
}

export function registerFileLaunchHandler(
  onBundleText: (text: string, filename: string) => void | Promise<void>
): void {
  if (typeof window === 'undefined' || !window.launchQueue?.setConsumer) return;
  window.launchQueue.setConsumer(async params => {
    const fileHandle = params?.files?.[0];
    if (!fileHandle) return;
    try {
      const file = await fileHandle.getFile();
      const text = await file.text();
      await onBundleText(text, file.name);
    } catch {
      // Ignore malformed OS file launch handles
    }
  });
}

export interface PwaState {
  isOnline: boolean;
  isInstalled: boolean;
  canInstall: boolean;
  swStatus: SwStatus;
  promptInstall: () => Promise<'accepted' | 'dismissed' | 'unavailable'>;
  applyUpdate: () => void;
}

export function usePwaState(): PwaState {
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [isInstalled, setIsInstalled] = useState<boolean>(() => detectInstalled());
  const [, setTick] = useState(0);

  useEffect(() => {
    initPwa();
    const forceUpdate = () => {
      setIsInstalled(detectInstalled());
      setTick(t => t + 1);
    };
    listeners.add(forceUpdate);

    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    const mq = window.matchMedia?.('(display-mode: standalone)');
    const onMqChange = () => setIsInstalled(detectInstalled());
    mq?.addEventListener?.('change', onMqChange);

    return () => {
      listeners.delete(forceUpdate);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      mq?.removeEventListener?.('change', onMqChange);
    };
  }, []);

  const promptInstall = useCallback(async (): Promise<'accepted' | 'dismissed' | 'unavailable'> => {
    if (!deferredInstallPrompt) return 'unavailable';
    const promptEvent = deferredInstallPrompt;
    deferredInstallPrompt = null;
    emit();
    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      return choice.outcome;
    } catch {
      return 'dismissed';
    }
  }, []);

  const applyUpdate = useCallback(() => {
    if (waitingWorker) {
      waitingWorker.postMessage({ type: 'SKIP_WAITING' });
      let reloaded = false;
      navigator.serviceWorker?.addEventListener('controllerchange', () => {
        if (!reloaded) {
          reloaded = true;
          window.location.reload();
        }
      });
      // Fallback reload if controllerchange does not fire quickly
      window.setTimeout(() => {
        if (!reloaded) {
          reloaded = true;
          window.location.reload();
        }
      }, 600);
    } else {
      window.location.reload();
    }
  }, []);

  return {
    isOnline,
    isInstalled,
    canInstall: Boolean(deferredInstallPrompt) && !isInstalled,
    swStatus: currentSwStatus,
    promptInstall,
    applyUpdate
  };
}
