import React from 'react';

/** Pemisah lane atau area di papan: pita biru muda selebar papan. */
const LaneHeader = ({ name, machines, batches }) => (
  <h3 className="!mt-5 flex items-center gap-2.5 rounded-xl bg-primary/10 px-3 py-2 text-sm font-semibold text-primary first:!mt-0 dark:bg-primary/25 dark:text-blue-200">
    <span className="h-4 w-1 shrink-0 rounded-full bg-primary dark:bg-blue-300" />
    {name}
    <span className="ml-auto text-[11px] font-normal tabular-nums">
      {machines} mesin · {batches} batch
    </span>
  </h3>
);

export default LaneHeader;
