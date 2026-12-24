import { registerComposerAccessory } from "@/components/editor/chat-panel";
import { HarnessPicker } from "./harness-picker";
import { FolderAccess } from "./folder-access";
import { BrandPicker } from "./brand-picker";

/**
 * The desktop's controls around the chat box.
 *
 * What the agent can see stays in the box, beside the attach button that adds
 * to it. Which project the video is in and which model runs the turn go under
 * it, laid out as the start screen does.
 */
registerComposerAccessory(
  ({ projectId }) => <FolderAccess hideWhenEmpty projectId={projectId} />,
  ({ projectId }) => (
    <div className="mt-1 flex items-center justify-between gap-2">
      <BrandPicker placement="up" projectId={projectId} bare />
      <HarnessPicker placement="up" bare />
    </div>
  ),
);
