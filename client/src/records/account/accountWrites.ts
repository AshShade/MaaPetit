/** 按账号排队写盘：同一个账号的修改按先后依次写，不同账号互不阻塞。料理记录和背包存的是同一份库存，排同一个队 */

/** 每个账号排在队尾的那一次；写完就拿掉 */
const tails = new Map<string, Promise<void>>();

/** 还有修改没写完的账号。要读到写完之后的，先等它 */
export const pendingWrites: ReadonlyMap<string, Promise<void>> = tails;

/** 排到这个账号的队尾；前面的失败了，后面的照样写 */
export function queueWrite<T>(account: string, write: () => Promise<T>): Promise<T> {
  const run = (tails.get(account) ?? Promise.resolve()).then(write);
  const done = () => {
    if (tails.get(account) === tail) tails.delete(account);
  };
  const tail = run.then(done, done);
  tails.set(account, tail);
  return run;
}
