import * as Context from "effect/Context";
import * as Layer from "effect/Layer";

export class DesktopPrimaryPaste extends Context.Service<
  DesktopPrimaryPaste,
  {
    readonly enabled: boolean;
  }
>()("@t3tools/desktop/app/DesktopPrimaryPaste") {}

export const layer = Layer.succeed(DesktopPrimaryPaste, DesktopPrimaryPaste.of({ enabled: true }));
