import { invoke } from '@tauri-apps/api/core';
import { createImmichMutation, type MutationState } from './immichMutations';

export type Favorite = MutationState<boolean>;
export const {
  read: readFavorite,
  write: writeFavorite,
  useRevision: useFavoriteRevision,
} = createImmichMutation({
  action: 'favorite',
  valid: (value): value is boolean => typeof value === 'boolean',
  request: (scope, assetId, favorite) => invoke<boolean>('mobile_immich_favorite', { scope, assetId, favorite }),
});
