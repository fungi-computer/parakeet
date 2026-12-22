import { providerOrder } from "@fungi.computer/shiitake/model-list";
import type { WhistlePrompt } from "@fungi.computer/whistle";
import type {
  LoginProvider,
  LoginMethodKind,
  ProviderAccess,
} from "./account-commands.js";

/** Whistle-owned choice options returned by the provider grouping helper. */
export type ChoiceOptions = Extract<
  WhistlePrompt,
  { type: "choice" }
>["options"];

export function isSignedIn(access: ProviderAccess) {
  return (
    access.reauthenticate !== true &&
    (access.type === "oauth" || access.verified === true)
  );
}

/** Group the existing registry or model providers without owning another catalog. */
export function providerChoices(
  providers: readonly LoginProvider[],
  access: readonly ProviderAccess[],
  popularProviderIds: readonly string[],
  method?: LoginMethodKind,
): ChoiceOptions {
  const configured = new Map(
    access.map((provider) => [provider.providerId, provider]),
  );
  const popular = new Set(popularProviderIds);
  const groups = [
    "Signed in",
    "Sign in again",
    "Configured",
    "Popular",
    "More providers",
  ] as const;
  const group = (id: string) => {
    const credential = configured.get(id);
    if (credential?.reauthenticate === true) return 1;
    if (credential) return isSignedIn(credential) ? 0 : 2;
    return popular.has(id) ? 3 : 4;
  };
  const compare = providerOrder(new Set(configured.keys()), popularProviderIds);
  return [
    ...new Map(providers.map((provider) => [provider.id, provider])).values(),
  ]
    .sort((a, b) => group(a.id) - group(b.id) || compare(a, b))
    .map((provider) => {
      const methods = provider.methods
        .filter((one) => method === undefined || one.kind === method)
        .map((one) => (one.kind === "api_key" ? "API key" : "Subscription"));
      const credential = configured.get(provider.id);
      // Fungi's sign-in is the Fungi account; its Team pays, not a subscription.
      const description =
        provider.id === "fungi"
          ? "Fungi account"
          : method === undefined && credential?.type === "oauth"
            ? "Subscription"
            : method === undefined && credential?.type === "api_key"
              ? "API key"
              : methods.length > 0
                ? methods.join(" or ")
                : credential?.type === "oauth"
                  ? "Subscription"
                  : credential?.type === "api_key"
                    ? "API key"
                    : undefined;
      const choice: ChoiceOptions[number] = {
        value: provider.id,
        label: provider.name,
        group: groups[group(provider.id)],
      };
      if (description === undefined) return choice;
      return { ...choice, description };
    });
}
