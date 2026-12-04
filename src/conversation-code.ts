/** A failed code download requires a page reload, not another Session open. */
export class ConversationCodeUnavailable extends Error {
  override readonly name = "ConversationCodeUnavailable";
  constructor(cause: unknown) {
    super("Chat couldn't load. Reload to try again.", { cause });
  }
}

/** Name import failures before they cross the asynchronous conversation owner. */
export async function loadConversationCode<T>(
  load: () => Promise<T>,
): Promise<T> {
  try {
    return await load();
  } catch (cause: unknown) {
    throw new ConversationCodeUnavailable(cause);
  }
}
