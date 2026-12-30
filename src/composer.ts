import { useCallback, useMemo } from "react";
import {
  useConversationScope,
  useStoreAtom,
  useStoreSetter,
} from "./conversation-scope.js";
import type { ParakeetHostFacts } from "./host-facts.js";
import type { ComposerController } from "./conversation.js";

/** Read and mutate the current conversation draft and prompt. */
export function useComposer(): ComposerController {
  const { atoms } = useConversationScope();
  const draft = useStoreAtom(atoms.draftAtom);
  const images = useStoreAtom(atoms.draftImagesAtom);
  const omittedImages = useStoreAtom(atoms.omittedDraftImagesAtom);
  const files = useStoreAtom(atoms.draftFilesAtom);
  const attachFiles = useStoreSetter(atoms.attachFilesAtom);
  const removeFile = useStoreSetter(atoms.removeFileAtom);
  const recallState = useStoreAtom(atoms.recallStateAtom);
  const recall = useStoreSetter(atoms.recallAtom);
  const failure = useStoreAtom(atoms.failureAtom);
  const admissionError = useStoreAtom(atoms.admissionErrorAtom);
  const setDraft = useStoreSetter(atoms.setDraftAtom);
  const setImages = useStoreSetter(atoms.setImagesAtom);
  const checkpointDraft = useStoreSetter(atoms.checkpointDraftAtom);
  const send = useStoreSetter(atoms.sendAtom);
  const sendNow = useStoreSetter(atoms.sendDraftNowAtom);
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
      omittedImages,
      files,
      attachFiles,
      removeFile,
      recall,
      recallState,
      dismissFailed,
      failure,
      retry: retryLatest,
      send,
      sendNow,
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
      omittedImages,
      files,
      attachFiles,
      removeFile,
      recall,
      recallState,
      dismissFailed,
      failure,
      retryLatest,
      send,
      sendNow,
      setDraft,
      setImages,
      submitCommand,
    ],
  );
}

/**
 * The host facts as this conversation may use them: `connectModel` answers true
 * only while the press that asked still stands, so nothing is sent later on the
 * person's key or credit without it.
 */
export function useHeldHostFacts(facts: ParakeetHostFacts): ParakeetHostFacts {
  const { atoms } = useConversationScope();
  const hold = useStoreSetter(atoms.holdForModelAtom);
  const { connectModel } = facts;
  return useMemo(
    () =>
      connectModel === undefined
        ? facts
        : { ...facts, connectModel: () => hold(connectModel) },
    [connectModel, facts, hold],
  );
}
