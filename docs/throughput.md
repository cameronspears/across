# Local transfer benchmark

On one 10-core Apple M4 with 16 GB of RAM, Chrome 159.0.8154.113, Node 23.10.0.
Compared bbe9a10 (port 18751) with 511ea0f (18752), before the visual merge.
Two fresh Chrome profiles per pair, default hidden mode, no relay, one transfer at
a time. A sent first, then B sent to A. Direction therefore includes order and
warm-up effects. [Raw samples](throughput.jsonl) include one-minute load averages.
Other work on the Mac and browser scheduling can affect these numbers.

| Input | Direction | Pairs per version | Median MB/s before → after | Download time range, ms before → after |
| --- | --- | ---: | ---: | ---: |
| 64 MiB JSON lines | A → B | 4 | 184.93 → 230.22 | 356–375 → 289–302 |
| 64 MiB JSON lines | B → A | 4 | 185.15 → 219.71 | 355–371 → 294–311 |
| 32 MiB pseudorandom | A → B | 2 | 48.17 → 50.94 | 694–699 → 646–672 |
| 32 MiB pseudorandom | B → A | 2 | 13.51 → 14.64 | 2290–2713 → 2279–2306 |

The median log transfer went from 185.15 to 225.60 MB/s (+21.8%), or 362.5
to 297.5 ms. Including page load, file selection, link setup and Download,
the median was 657 → 609 ms. Setup alone was 293.5 → 309.5 ms. All 24
downloads matched SHA-256. MB/s means decimal original file bytes per second
from clicking Download through Chrome's completed download event. The 64 MiB
file sent exactly 5,547,242 binary bytes in 24 messages either way.

The page and a dedicated worker independently deflate adjacent blocks. The
worker starts only after a probe passes on machines reporting at least four
logical CPUs. Until it is ready the page continues normally. No extra raw
Blob copy is needed for the compression stream. The worker reads a file slice
and transfers the output buffer back. Only the page sends data, in order,
with the existing size, message, and backpressure rules. Receiver code, wire
format, encryption, signaling and budgets are unchanged.

Median sender main-thread task duration fell from 233 to 139 ms for logs.
Receiver duration was 53 → 54 ms. These exclude worker CPU. Maximum sampled
post-transfer JS heap was 2 MiB in both versions, excluding external buffers,
worker memory and native allocations. Median peak sender queue rose from
693,480 to 904,311 bytes. No claim of lower total CPU or peak memory.

Random data filled the sender queue to 4,456,448 bytes, used no worker and
showed large order-related variation. No reliable speedup there. Exploratory
4, 16 and 64 KiB messages did not consistently beat 256 KiB. Further work
should isolate WebRTC/SCTP transport behavior on two devices. A local Node
TCP stream (256 MiB each way, no iperf3 installed) measured 4654/6239 and
5136/7546 MB/s in the two runs. The Wi-Fi interface reported a 585 Mbit/s
transmit rate (73.1 MB/s before overhead). No second LAN machine was available.
Neither same-host TCP nor Chrome here measures physical Wi-Fi goodput.

## Repeat

In two checkouts with dependencies installed, run the baseline with
`PORT=18751 node dev.mjs` and candidate with `PORT=18752 node dev.mjs`
in separate terminals, with relay and cloud credentials unset. From the
candidate checkout with Chrome on macOS and test dependencies installed, run

```sh
KINDS=logs MIB=64 node test/throughput.mjs 18751 18752 18752 18751 18751 18752 18752 18751
KINDS=random MIB=32 node test/throughput.mjs 18751 18752 18752 18751
KINDS=mixed MIB=29 node test/throughput.mjs 18752
for MODE in old disabled error; do
  MODE=$MODE KINDS=logs MIB=29 node test/throughput.mjs 18752
done
```

The last three cases simulate missing CompressionStream, missing Worker and
a failed worker job. Run the error case on a machine with at least four
logical CPUs and a locally available worker script. The harness rejects
nonempty ICE server lists. Stop both dev servers when finished.

## Two-device Wi-Fi follow-up

1. Put two authorized devices on the same Wi-Fi, hold placement fixed, and
   record their models, browsers, link rates and channel. Stop competing traffic.
2. With iperf3 available, run `iperf3 -s -B <LAN-IP>` on B. On A run
   `iperf3 -c <LAN-IP> -t 15`, then repeat with `-R`. Record receiver
   goodput for three pairs and stop the server.
3. Use secure test origins serving the baseline and candidate with relay off.
   Verify the selected WebRTC pair is host-to-host. Alternate builds for at
   least three pairs in both directions with the same 256 MiB random file
   and the same 256 MiB text file. Check SHA-256 after every download.
4. Report median and range from Download to disk completion, plus setup
   separately. Compare random-file Mbit/s to same-direction TCP goodput.
   Report compressed bytes and original bytes separately for text.
