export function createTaskList() {
  const tasks = [];
  return {
    add(title) {
      if (typeof title !== "string" || title.trim() === "") {
        throw new TypeError("a task title must be a non-empty string");
      }
      tasks.push({ title, done: false });
    },
    complete(index) {
      if (index < 0 || index >= tasks.length) {
        throw new RangeError(`no task at index ${index}`);
      }
      tasks[index].done = true;
    },
    remaining() {
      return tasks.filter((task) => !task.done).length;
    },
    all() {
      return [...tasks];
    },
  };
}
