import { DEFAULT_PREFERENCES, DEFAULT_STATE } from "./constants.js";

const STORAGE_KEY = "leetcommit_state";
const MAX_HISTORY_ITEMS = 100;
const MAX_SYNCED_IDS = 500;

export class ExtensionStorage {
  constructor(storageArea = chrome.storage.local) {
    this.storage = storageArea;
  }

  async getState() {
    const result = await this.storage.get(STORAGE_KEY);
    const saved = result?.[STORAGE_KEY] || {};
    return {
      ...DEFAULT_STATE,
      ...saved,
      preferences: {
        ...DEFAULT_PREFERENCES,
        ...(saved.preferences || {})
      },
      syncHistory: Array.isArray(saved.syncHistory) ? saved.syncHistory : [],
      syncedSubmissionIds: Array.isArray(saved.syncedSubmissionIds)
        ? saved.syncedSubmissionIds
        : []
    };
  }

  async setState(nextState) {
    await this.storage.set({ [STORAGE_KEY]: nextState });
    return nextState;
  }

  async updateState(updater) {
    const current = await this.getState();
    const patch = typeof updater === "function" ? await updater(current) : updater;
    const next = {
      ...current,
      ...patch,
      preferences: {
        ...current.preferences,
        ...(patch?.preferences || {})
      }
    };
    return this.setState(next);
  }

  async appendSyncHistory(entry) {
    return this.updateState((state) => {
      const nextHistory = [entry, ...state.syncHistory].slice(0, MAX_HISTORY_ITEMS);
      const nextIds = entry.submissionId
        ? Array.from(new Set([String(entry.submissionId), ...state.syncedSubmissionIds])).slice(
            0,
            MAX_SYNCED_IDS
          )
        : state.syncedSubmissionIds;
      return {
        syncHistory: nextHistory,
        syncedSubmissionIds: nextIds
      };
    });
  }

  async clearHistory() {
    return this.updateState({ syncHistory: [], syncedSubmissionIds: [] });
  }
}
