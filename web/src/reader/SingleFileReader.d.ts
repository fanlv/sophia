import type { ReactNode } from 'react';
import type { FileContent } from '../utils/file';

export interface SingleFileReaderProps {
  name: string;
  path: string;
  data: Pick<FileContent, 'content' | 'modified' | 'size'>;
  userId?: string;
  environmentId?: string;
  jobId: string;
  shareToken?: string;
  commentsEnabled: boolean;
  canWriteComments: boolean;
  canDeleteOthers: boolean;
  source: boolean;
  wrapSource: boolean;
  line?: number;
  endLine?: number;
  saving: boolean;
  editor?: ReactNode;
  sourceActions?: ReactNode;
  actions?: ReactNode;
  menuActions?: ReactNode;
  notices?: ReactNode;
  onSourceChange: (next: boolean) => void;
  onOpenFile?: (path: string, anchor: string) => void;
  onReload: () => void;
}

export default function SingleFileReader(props: SingleFileReaderProps): ReactNode;
