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
  filesystem?: string;
  solidState?: boolean;
}
