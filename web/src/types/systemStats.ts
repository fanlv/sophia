export interface SystemStats {
  hostname: string;
  platform?: string;
  platformVersion?: string;
  kernelVersion?: string;
  sampledAt: string;
  cpu: {
    model: string;
    logicalCores: number;
    usagePercent: number;
  } | null;
  memory: SystemCapacityStats | null;
  disk: SystemDiskStats | null;
  dataDisk?: SystemDiskStats;
  disks?: SystemDiskStats[];
  errors: string[];
}

export interface SystemCapacityStats {
  totalBytes: number;
  usedBytes: number;
  availableBytes: number;
  usagePercent: number;
}

export interface SystemDiskStats extends SystemCapacityStats {
  path: string;
  name?: string;
  device?: string;
  filesystem?: string;
  solidState?: boolean;
  usageUnavailable?: boolean;
}

export function systemDisks(report: SystemStats | null | undefined) {
  return report?.disks ?? [report?.disk, report?.dataDisk].filter((disk): disk is SystemDiskStats => disk != null);
}
