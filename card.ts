/** The confirm cards' types where prifly knows more than the published `@prifly/extension-api` does. */

import type { ConfirmSpec, ExtensionApi } from "@prifly/extension-api";

/** A picture shown on a confirm card. */
export type CardImage = { mimeType: string; bytes: Uint8Array; name?: string };

/**
 * A confirm card with `images` (drawn on the card), which the published `@prifly/extension-api`
 * does not declare yet. A prifly that does not know the field ignores it.
 */
export type CardSpec = ConfirmSpec & { images?: CardImage[] };

/**
 * prifly's api with `confirmEdit` (feature "confirm-edit"), which the published
 * `@prifly/extension-api` does not declare yet: `confirm` with `content` drawn as an editable text
 * area. Confirm answers the text as the reader left it; null is whatever `confirm` would answer
 * false to.
 */
export type EditableApi = ExtensionApi & {
  confirm?: (spec: CardSpec) => Promise<boolean>;
  confirmEdit?: (spec: CardSpec & { content: string }) => Promise<string | null>;
};
