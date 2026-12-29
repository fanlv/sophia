import './MarkdownReader.css';

const readerIcons = {
  back: 'm10 6-6 6 6 6m-6-6h16',
  check: 'm5 12 4 4L19 6',
  close: 'm6 6 12 12M18 6 6 18',
  code: 'm8 6-6 6 6 6m8-12 6 6-6 6m-3-14-2 16',
  collapse: 'M3 9h6V3m6 0v6h6M3 15h6v6m6 0v-6h6',
  contents: 'M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01',
  comment: 'M21 11.5a7.5 7.5 0 0 1-7.5 7.5H8l-5 2 1.6-4.6A7.5 7.5 0 0 1 10.5 4h3A7.5 7.5 0 0 1 21 11.5ZM8 10h8m-8 4h5',
  copy: 'M8 8h12v12H8zM16 4H4v12',
  clipboard: 'M9 5H6a2 2 0 0 0-2 2v13h16V7a2 2 0 0 0-2-2h-3M9 3h6v4H9zm-1 9h8m-8 4h5',
  download: 'M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4',
  eye: 'M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6-10-6-10-6zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  expand: 'M9 3H3v6m12-6h6v6M3 15v6h6m6 0h6v-6',
  folder: 'M3 6h6l2 2h10v12H3z',
  folderCopy: 'M2 17V5a2 2 0 0 1 2-2h5l2 2h7M6 10a2 2 0 0 1 2-2h3l2 2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2z',
  link: 'M10 13a4 4 0 0 0 6 .5l3-3a4 4 0 0 0-5.7-5.7l-1.7 1.7m2.4 4.5a4 4 0 0 0-6-.5l-3 3a4 4 0 0 0 5.7 5.7l1.7-1.7',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  share: 'M20.5 5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zm-12 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zm12 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM8.2 10.7l7.6-4.4m-7.6 7 7.6 4.4',
  top: 'm6 10 6-6 6 6m-6-6v16',
  type: 'M3 5h12M9 5v14m6-8h6m-3 0v8',
  unlink: 'm10 7.5 3-3a4.24 4.24 0 0 1 6 6l-3 3m-2 3-3 3a4.24 4.24 0 0 1-6-6l3-3M4.5 5l2 2m11 10 2 2',
  wrap: 'M4 6h16M4 12h13a3 3 0 0 1 0 6h-5m2-2-2 2 2 2M4 18h4',
};

export function ReaderIcon({ name }: { name: keyof typeof readerIcons }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={name === 'more' ? '3' : '1.8'} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={readerIcons[name]} />
    </svg>
  );
}
