---
"@mapequation/d3gl": patch
---

The GPU layout computes node ids and counts in 32 bits in every shader. Four of its shaders left the integer precision to the device, so a layout of more than 32,767 nodes could go wrong on a GPU that uses 16-bit integers there.
