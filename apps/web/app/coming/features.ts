export type Feature = {
  group: 'Soon' | 'Later';
  title: string;
  description: string;
  issues: number[];
};

export const FEATURES: Feature[] = [
  {
    group: 'Soon',
    title: 'Conversations that remember',
    description: 'Ask follow-up questions that build on earlier ones, and find past conversations again later.',
    issues: [4],
  },
  {
    group: 'Soon',
    title: 'Answers that appear as they are written',
    description: 'See the answer word by word instead of waiting for the whole reply.',
    issues: [9],
  },
  {
    group: 'Soon',
    title: 'Scanned PDFs',
    description: 'Ask questions about scanned paper documents, not only PDFs with selectable text.',
    issues: [136],
  },
  {
    group: 'Soon',
    title: 'Delete your account',
    description: 'Remove your account and everything in it in one step.',
    issues: [3],
  },
  {
    group: 'Later',
    title: 'More ways to sign in',
    description: 'Sign in with Google, or with a link sent to your email.',
    issues: [1, 2],
  },
  {
    group: 'Later',
    title: 'Run it at home',
    description: 'Host AskMyDoc on a home computer for everyone in your household.',
    issues: [5],
  },
  {
    group: 'Later',
    title: 'Sharper answers',
    description: 'A second check ranks the passages found in your documents, so answers draw on the most relevant ones.',
    issues: [107],
  },
  {
    group: 'Later',
    title: "Know what's inside",
    description: 'A short summary and the key points of each document, with citations, right after upload.',
    issues: [163],
  },
  {
    group: 'Later',
    title: 'Folders and tags',
    description: 'Group documents (Home, Work, Insurance) and ask within a group.',
    issues: [164],
  },
  {
    group: 'Later',
    title: 'More file types',
    description: 'Upload spreadsheets, slides, emails and photos of documents.',
    issues: [165],
  },
];
