/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

declare const __APP_VERSION__: string;
declare const __BUILD_ID__: string;

interface ImportMetaEnv {
  /** Comma separated relay list, e.g. "mqtt:wss://broker.example:8884/mqtt,relay:wss://signal.example.dev". */
  readonly VITE_SIGNALING_RELAYS?: string;
  /** JSON array of RTCIceServer objects that replaces the built-in STUN list. */
  readonly VITE_ICE_SERVERS?: string;
  /** URL returning `{ "iceServers": [...] }` with short-lived TURN credentials. */
  readonly VITE_TURN_CREDENTIALS_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
