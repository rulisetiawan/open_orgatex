import React from 'react';

/** Ikon fungsi: simbol putih di kotak warna jenis pekerjaannya. meta dari getFunctionIconMeta. */
const FunctionIcon = ({ meta, size = 24 }) => (
  <span
    aria-hidden="true"
    className={`inline-flex shrink-0 items-center justify-center rounded-[28%] text-white ${meta.tile}`}
    style={{ width: size, height: size }}
  >
    <meta.icon size={Math.round(size * 0.64)} weight={meta.weight} />
  </span>
);

export default FunctionIcon;
