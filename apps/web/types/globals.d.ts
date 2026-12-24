export {};

declare global {
  interface Window {
    /**
     * Injected by the Tauri desktop shell before the page loads. Points the web UI at the
     * embedded OpenPrint daemon that owns the native BLE transport.
     */
    __OPENPRINT_DAEMON__?: { url: string; token: string };
    __TAURI_INTERNALS__?: unknown;
  }
}
