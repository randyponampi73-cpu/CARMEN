import assert from 'node:assert/strict';
import test from 'node:test';
import { getChatPanelBannerState } from './chatUiState';

test('getChatPanelBannerState suppresses background running banner and unlocks composer on streamError (P2-16)', () => {
  assert.deepEqual(
    getChatPanelBannerState({
      streaming: false,
      agentActive: true,
      streamError: 'network error',
    }),
    {
      showBackgroundRunningBanner: false,
      isComposerReadOnly: false,
    }
  );

  assert.deepEqual(
    getChatPanelBannerState({
      streaming: false,
      agentActive: true,
      streamError: null,
    }),
    {
      showBackgroundRunningBanner: true,
      isComposerReadOnly: true,
    }
  );

  assert.deepEqual(
    getChatPanelBannerState({
      streaming: true,
      agentActive: true,
      streamError: null,
    }),
    {
      showBackgroundRunningBanner: false,
      isComposerReadOnly: true,
    }
  );

  assert.deepEqual(
    getChatPanelBannerState({
      streaming: false,
      agentActive: false,
      streamError: null,
    }),
    {
      showBackgroundRunningBanner: false,
      isComposerReadOnly: false,
    }
  );
});
