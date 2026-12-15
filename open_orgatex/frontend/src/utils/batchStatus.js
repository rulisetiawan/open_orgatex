/** Status batch planning: biru pekat = jalan, biru muda = antrean, netral = rencana. */
export const BATCH_STATUS = {
  RUNNING: {
    label: 'Jalan',
    dot: 'bg-primary',
    badge: 'bg-primary text-white',
    block: 'border-primary bg-primary text-white hover:bg-primary/90',
  },
  QUEUED: {
    label: 'Antrean',
    dot: 'bg-blue-300',
    badge: 'bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-200',
    block:
      'border-blue-200 bg-blue-50 text-blue-800 hover:bg-blue-100 dark:border-blue-500/30 dark:bg-blue-500/15 dark:text-blue-100 dark:hover:bg-blue-500/25',
  },
  PLANNING: {
    label: 'Rencana',
    dot: 'bg-gray-300 dark:bg-gray-500',
    badge: 'bg-gray-100 text-gray-600 dark:bg-white/10 dark:text-gray-300',
    block:
      'border-dashed border-gray-300 bg-white text-black hover:bg-gray-50 dark:border-gray-600 dark:bg-transparent dark:text-white dark:hover:bg-white/5',
  },
};

export const STATUS_ORDER = ['RUNNING', 'QUEUED', 'PLANNING'];

export const batchStatus = (batch) => String(batch?.status || 'PLANNING').toUpperCase();
