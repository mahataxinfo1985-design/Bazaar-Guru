import { useQuery } from '@tanstack/react-query';
import { mobileApi } from '../lib/api';
import { useAuthBusiness } from '../providers/AuthBusinessProvider';
import { useAppStore } from '../store/useAppStore';

export function useWorkspaceData() {
  const { session, activeBusinessId } = useAuthBusiness();
  const setLastSyncedAt = useAppStore((s) => s.setLastSyncedAt);

  return useQuery({
    queryKey: ['bootstrap', activeBusinessId],
    enabled: Boolean(session?.user && activeBusinessId),
    queryFn: async () => {
      const res = await mobileApi.getBootstrap(activeBusinessId!);
      setLastSyncedAt(res.syncedAt);
      return res;
    },
    staleTime: 10_000,
  });
}
