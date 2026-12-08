if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    (async () => {
      try {
        const PWA_BOOTSTRAP_VERSION = '20261208-stock-return-substitute-v1';
        const PWA_BOOTSTRAP_KEY = 'olvendPwaBootstrapVersion';
        const PWA_RELOAD_KEY = 'olvendPwaReloadVersion';
        let reloadingForUpdate = false;

        navigator.serviceWorker.addEventListener('controllerchange', () => {
          if (reloadingForUpdate || sessionStorage.getItem(PWA_RELOAD_KEY) === PWA_BOOTSTRAP_VERSION) return;
          reloadingForUpdate = true;
          sessionStorage.setItem(PWA_RELOAD_KEY, PWA_BOOTSTRAP_VERSION);
          window.location.reload();
        });

        const registration = await navigator.serviceWorker.register('./sw.js?v=20261208-stock-return-substitute-v1', {
          updateViaCache: 'none'
        });
        await registration.update();

        if (registration.waiting) {
          registration.waiting.postMessage({ type: 'SKIP_WAITING' });
        }

        localStorage.setItem(PWA_BOOTSTRAP_KEY, PWA_BOOTSTRAP_VERSION);
      } catch (error) {
        console.error('PWA registrace service workeru selhala:', error);
      }
    })();
  });
}
