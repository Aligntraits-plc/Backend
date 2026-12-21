const siteUrl = () => (process.env.WEBSITE_URL || 'https://aligntraits.com').replace(/\/+$/, '');

/*
  Demo videos (21 Dec 2026). Each role's emails link straight to that role's video file on the
  website, such as https://www.aligntraits.com/assets/nwexgfr5tj.mp4. There is no demo page and
  no list of demos; the file names are random so one role's link does not reveal another's.
  The videos and their still images are in the frontend's public/assets folder. When a video is
  replaced, give the new file a new random name, because /assets files are cached for a year.
*/

export type DemoRole = 'student' | 'parent' | 'counsellor' | 'university' | 'ambassador';

const DEMOS: Record<DemoRole, { file: string; length: string; label: string; text: string }> = {
  student: { file: 'nwexgfr5tj', length: '1:04', label: 'New here? See how it works in 1 minute', text: 'A short video of the steps to see the courses you can realistically get into.' },
  parent: { file: '5pat4oz0j2', length: '0:59', label: 'New to AlignTraits? Watch the 1 minute parent demo', text: 'A short video of the steps for parents, from opening the report to unlocking it.' },
  counsellor: { file: 'xrolvwzdl9', length: '1:12', label: 'See the school portal in about a minute', text: 'A short video of the steps for counsellors, from setting up your account to your first student.' },
  university: { file: 'twp8pq31e5', length: '1:05', label: 'See the university portal in about a minute', text: 'A short video of the steps for universities, from setting up your account to your first applicant.' },
  ambassador: { file: 'a9eo92yvt9', length: '0:32', label: 'See how ambassadors share AlignTraits', text: 'A short video of the steps for ambassadors, from your link to your first sign up.' },
};

/** Fields the email templates use to show the demo block. */
export function demoFields(role: DemoRole) {
  const d = DEMOS[role];
  const base = siteUrl();
  return {
    demoUrl: `${base}/assets/${d.file}.mp4`,
    demoPoster: `${base}/assets/${d.file}.jpg`,
    demoLength: d.length,
    demoLabel: d.label,
    demoText: d.text,
  };
}
