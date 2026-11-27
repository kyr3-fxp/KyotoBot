function createTaskQueue(maxActive, maxWaiting) {
  let active = 0;
  const waiting = [];

  const startNext = () => {
    while (active < maxActive && waiting.length > 0) {
      const { task, resolve, reject } = waiting.shift();
      active++;
      Promise.resolve()
        .then(task)
        .then(resolve, reject)
        .finally(() => {
          active--;
          startNext();
        });
    }
  };

  return (task) => new Promise((resolve, reject) => {
    if (active >= maxActive && waiting.length >= maxWaiting) {
      const error = new Error('El bot está ocupado procesando archivos. Inténtalo de nuevo en un momento.');
      error.code = 'MEDIA_QUEUE_FULL';
      reject(error);
      return;
    }
    waiting.push({ task, resolve, reject });
    startNext();
  });
}

// Media conversion consumes CPU; downloads consume bandwidth and hold buffers.
export const runMediaTask = createTaskQueue(2, 8);
export const runMediaDownload = createTaskQueue(4, 12);
