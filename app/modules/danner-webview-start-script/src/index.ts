import { requireOptionalNativeModule } from 'expo';

type DannerWebViewStartScriptModule = {
  addStartScript: (viewTag: number, script: string, origins: string[]) => Promise<boolean>;
  removeStartScript: (viewTag: number) => Promise<boolean>;
  releaseScreen?: (viewTag: number) => Promise<boolean>;
};

const nativeModule = requireOptionalNativeModule<DannerWebViewStartScriptModule>(
  'DannerWebViewStartScript',
);

// Android only: runs `script` before any page script in every document of `origins` the
// WebView with `viewTag` loads. False when the WebView lacks the feature or the module is
// absent (iPhone), so the caller keeps its own injection.
export async function addWebViewStartScript(
  viewTag: number,
  script: string,
  origins: string[],
): Promise<boolean> {
  try {
    return (await nativeModule?.addStartScript(viewTag, script, origins)) === true;
  } catch {
    return false;
  }
}

// Android only: clears the keep-screen-on the WebView's media wake lock can leave behind.
export async function releaseWebViewScreen(viewTag: number): Promise<void> {
  try {
    await nativeModule?.releaseScreen?.(viewTag);
  } catch {
    return;
  }
}

export async function removeWebViewStartScript(viewTag: number): Promise<void> {
  try {
    await nativeModule?.removeStartScript(viewTag);
  } catch {
    return;
  }
}
