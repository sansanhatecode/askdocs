import { pipeline, type FeatureExtractionPipeline } from "@huggingface/transformers";

/** Must match the vector(N) column in db/schema.sql. */
export const EMBEDDING_DIM = 384;

export interface Embedder {
  embedDocuments(texts: string[]): Promise<number[][]>;
  embedQuery(text: string): Promise<number[]>;
}

/**
 * Embeddings computed on this machine with an ONNX model, so document text is
 * never sent to a third party for indexing. The model is downloaded from the
 * Hugging Face hub on first use and cached on disk afterwards.
 *
 * E5 models are trained with a "query: " / "passage: " prefix on each input;
 * leaving it out noticeably hurts retrieval quality.
 */
export class LocalE5Embedder implements Embedder {
  private extractor: Promise<FeatureExtractionPipeline> | undefined;

  constructor(
    private readonly model: string,
    private readonly batchSize = 16,
  ) {}

  async embedDocuments(texts: string[]): Promise<number[][]> {
    const vectors: number[][] = [];
    for (let i = 0; i < texts.length; i += this.batchSize) {
      const batch = texts.slice(i, i + this.batchSize).map((t) => `passage: ${t}`);
      vectors.push(...(await this.run(batch)));
    }
    return vectors;
  }

  async embedQuery(text: string): Promise<number[]> {
    const [vector] = await this.run([`query: ${text}`]);
    return vector!;
  }

  private async run(inputs: string[]): Promise<number[][]> {
    this.extractor ??= pipeline("feature-extraction", this.model, {
      dtype: "q8",
    }) as unknown as Promise<FeatureExtractionPipeline>;
    const extractor = await this.extractor;
    // Mean pooling + L2 normalisation, so cosine similarity is a plain dot product.
    const output = await extractor(inputs, { pooling: "mean", normalize: true });
    const vectors = output.tolist() as number[][];
    for (const v of vectors) {
      if (v.length !== EMBEDDING_DIM) {
        throw new Error(
          `Embedding model "${this.model}" returned ${v.length} dimensions, but the database column is vector(${EMBEDDING_DIM}).`,
        );
      }
    }
    return vectors;
  }
}
