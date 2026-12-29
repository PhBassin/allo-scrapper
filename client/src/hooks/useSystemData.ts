import { useContext, useEffect, useState, useCallback } from 'react';
import { AuthContext } from '../contexts/AuthContext.js';
import { getSystemInfo, getMigrations, getSystemHealth } from '../api/system.js';
import type { SystemInfo, MigrationsInfo, SystemHealth } from '../api/system.js';

interface SystemData {
  systemInfo: SystemInfo | null;
  migrations: MigrationsInfo | null;
  health: SystemHealth | null;
  isLoading: boolean;
  error: string | null;
  reload: () => Promise<void>;
}

export function useSystemData(): SystemData {
  const { hasPermission } = useContext(AuthContext);
  const canViewInfo = hasPermission('system:info');
  const canViewHealth = hasPermission('system:health');
  const canViewMigrations = hasPermission('system:migrations');

  const [systemInfo, setSystemInfo] = useState<SystemInfo | null>(null);
  const [migrations, setMigrations] = useState<MigrationsInfo | null>(null);
  const [health, setHealth] = useState<SystemHealth | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    () =>
      Promise.all([
        canViewInfo ? getSystemInfo() : null,
        canViewMigrations ? getMigrations() : null,
        canViewHealth ? getSystemHealth() : null,
      ])
        .then(([infoData, migrationsData, healthData]) => {
          setSystemInfo(infoData);
          setMigrations(migrationsData);
          setHealth(healthData);
        })
        .catch((err: unknown) => {
          setError(err instanceof Error ? err.message : 'Failed to load system information');
        })
        .finally(() => setIsLoading(false)),
    [canViewInfo, canViewHealth, canViewMigrations]
  );

  const reload = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    await load();
  }, [load]);

  // A permission change loads the data again (effect below): show it as loading.
  const access = [canViewInfo, canViewHealth, canViewMigrations].join();
  const [loadedAccess, setLoadedAccess] = useState(access);
  if (access !== loadedAccess) {
    setLoadedAccess(access);
    setIsLoading(true);
    setError(null);
  }

  useEffect(() => {
    void load();
  }, [load]);

  return { systemInfo, migrations, health, isLoading, error, reload };
}

export function useAutoReload(active: boolean, reload: () => Promise<void>, intervalMs = 30000) {
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => {
      void reload();
    }, intervalMs);
    return () => clearInterval(id);
  }, [active, reload, intervalMs]);
}