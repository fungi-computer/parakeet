import { useCallback, useMemo } from "react";
import {
  useConversationScope,
  useStoreAtom,
  useStoreSetter,
} from "./conversation-scope.js";
import type { ComposerController } from "./conversation.js";

/** Read and mutate the current conversation draft and prompt. */
export function useComposer(): ComposerController {
  const { atoms } = useConversationScope();
  const draft = useStoreAtom(atoms.draftAtom);
  const images = useStoreAtom(atoms.draftImagesAtom);
  const recallState = useStoreAtom(atoms.recallStateAtom);
  const recall = useStoreSetter(atoms.recallAtom);
  const failure = useStoreAtom(atoms.failureAtom);
  const admissionError = useStoreAtom(atoms.admissionErrorAtom);
  const setDraft = useStoreSetter(atoms.setDraftAtom);
  const setImages = useStoreSetter(atoms.setImagesAtom);
  const checkpointDraft = useStoreSetter(atoms.checkpointDraftAtom);
  const send = useStoreSetter(atoms.sendAtom);
  const sendNow = useStoreSetter(atoms.sendDraftNowAtom);
  const sendPrompt = useStoreSetter(atoms.sendPromptAtom);
  const submitCommand = useStoreSetter(atoms.submitCommandAtom);
  const retry = useStoreSetter(atoms.retryAtom);
  const retryLatest = useCallback(() => {
    retry();
  }, [retry]);
  const dismissFailed = useStoreSetter(atoms.dismissFailedAtom);
  const cancel = useStoreSetter(atoms.cancelAtom);
  return useMemo(
    () => ({
      admissionError,
      cancel,
      checkpointDraft,
      draft,
      images,
      recall,
      recallState,
      dismissFailed,
      failure,
      retry: retryLatest,
      send,
      sendNow,
      sendPrompt,
      setDraft,
      setImages,
      submitCommand,
    }),
    [
      admissionError,
      cancel,
      checkpointDraft,
      draft,
      images,
      recall,
      recallState,
      dismissFailed,
      failure,
      retryLatest,
      send,
      sendNow,
      sendPrompt,
      setDraft,
      setImages,
      submitCommand,
    ],
  );
}
