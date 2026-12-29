/** 同時実行数を制限した処理の入力順の結果 */
export async function mapConcurrent<Input, Output>(
  inputs: readonly Input[],
  limit: number,
  convert: (input: Input, index: number) => Promise<Output>,
): Promise<Output[]> {
  const outputs: Output[] = [];
  const iterator = inputs.entries();
  let isFailed = false;
  const work = async (): Promise<void> => {
    for (const [index, input] of iterator) {
      if (isFailed) {
        return;
      }
      try {
        outputs[index] = await convert(input, index);
      } catch (error) {
        isFailed = true;
        throw error;
      }
    }
  };
  const results = await Promise.allSettled(Array.from({ length: limit }, work));
  const failure = results.find((result) => result.status === 'rejected');
  if (failure !== undefined) {
    throw failure.reason;
  }
  return outputs;
}
