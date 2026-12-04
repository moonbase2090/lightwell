/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_ENABLE_PROJECT_NOTES?: string;
  readonly VITE_ENABLE_NOTE_GIT?: string;
  readonly VITE_ENABLE_NOTES_STALE_ACTIONS?: string;
  readonly VITE_ENABLE_COMMIT_DIFF?: string;
  readonly VITE_ENABLE_MAP_POPOUT?: string;
  readonly VITE_ENABLE_NOTES_CAS?: string;
  readonly VITE_ENABLE_COMPOUND_LAYOUT?: string;
  readonly VITE_ENABLE_STATE_CHART?: string;
  readonly VITE_HANDED_MAP?: string;
}
