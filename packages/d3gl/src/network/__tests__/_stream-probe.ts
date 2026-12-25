import { Network } from "../network.js";

/**
 * A network that tells the test when a streamed layout frame has landed: its positions and LOD tree are adopted
 * and its coalesced repaint is requested, not yet run.
 */
export class StreamProbe extends Network {
  onStreamed: () => void = () => {};
  protected override scheduleLayoutRepaint(): void {
    super.scheduleLayoutRepaint();
    this.onStreamed();
  }
}
