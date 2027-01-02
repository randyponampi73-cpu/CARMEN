export interface ChatPanelBannerInput {
  streaming: boolean;
  agentActive: boolean;
  streamError: string | null | undefined;
}

export interface ChatPanelBannerState {
  showBackgroundRunningBanner: boolean;
  isComposerReadOnly: boolean;
}

/**
 * Computes atomic UI running/readonly state for ChatPanel (P2-16):
 * once a fatal stream/network error is present, the background-running banner
 * MUST NOT appear alongside the red error box.
 */
export function getChatPanelBannerState(input: ChatPanelBannerInput): ChatPanelBannerState {
  const hasError = Boolean(input.streamError);
  return {
    showBackgroundRunningBanner: !input.streaming && input.agentActive && !hasError,
    isComposerReadOnly: input.streaming || (input.agentActive && !hasError),
  };
}
