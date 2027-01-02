import { CloudCheck, CloudOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { GalleryItem } from './gallery';

export function MatchInfo({ item }: { item?: GalleryItem; scope: string }) {
  const { t } = useTranslation();
  const match = item?.match;
  if (!match) return null;
  const Icon = match.backedUp ? CloudCheck : CloudOff;
  return (
    <div className="flex items-center gap-3 border-b border-line py-4">
      <Icon className="shrink-0" size={22} />
      <div>
        {t(`mobile.connection.${match.state}`)}
        <div className="text-sm text-muted">
          {t(
            match.backedUp
              ? 'mobile.connection.backed'
              : match.backedUp === false
                ? 'mobile.connection.noBackup'
                : 'mobile.connection.unknownBackup',
          )}
        </div>
      </div>
    </div>
  );
}
