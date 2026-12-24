import { checkClientUpdate } from '../api/portal';
import { isNewerVersion } from '../api/ukey';

const FALLBACK_VERSION = '1.1.2';

export interface ClientInstaller {
  version: string;
  url: string;
  filename: string;
}

function installer(version: string, url: string): ClientInstaller {
  return { version, url, filename: `BidCopilot_Setup_${version}.exe` };
}

export const fallbackInstaller = installer(FALLBACK_VERSION, `/api/client/download/${FALLBACK_VERSION}`);

export async function fetchClientInstaller(): Promise<ClientInstaller> {
  // 传 0.0.0 查询最新发布，即使已安装相同版本也允许重新下载。
  try {
    const update = await checkClientUpdate();
    const version = update?.version;
    if (update?.available && update.file_available !== false && version && /^\d+\.\d+\.\d+$/.test(version)
      && !isNewerVersion(version, FALLBACK_VERSION) && update.download_url) {
      const url = new URL(update.download_url, window.location.origin);
      if (url.origin === window.location.origin && !url.username && !url.password) {
        return installer(version, url.href);
      }
    }
  } catch {
    // 查询超时或响应无效时，下载仍由后端按已发布版本校验。
  }
  return fallbackInstaller;
}
