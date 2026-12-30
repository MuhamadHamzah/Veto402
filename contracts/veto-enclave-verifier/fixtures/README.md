# Proofs of real machines

Intel TDX proofs that other projects published to test their own software. The tests and `scripts/check-enclave-proofs.mjs` send them to `veto-enclave-verifier`. Six machines made them, none of which is ours.

Every file holds the proof in the first line. The lines after it are the events that the machine recorded about its program, each as `type:name:value`. Both are in hex, otherwise unchanged. Files with a single line come from machines that recorded nothing in that register.

| File | From |
|---|---|
| `dstack-getquote.hex` | [dstack](https://github.com/Dstack-TEE/dstack/blob/dd4fc77d55777c9265ec8bf67a59c28ce86784c3/dstack/verifier/fixtures/tdx-lite-getquote.json) (Apache-2.0) |
| `dstack-report.hex` | [dstack](https://github.com/Dstack-TEE/dstack/blob/dd4fc77d55777c9265ec8bf67a59c28ce86784c3/dstack/verifier/fixtures/quote-report.json) (Apache-2.0) |
| `phala.hex` | [dcap-qvl](https://github.com/Phala-Network/dcap-qvl/blob/f9a862bbf2b90209750e4fb1b8b727dc7689335f/sample/tdx_quote) of Phala Network (MIT) |
| `google-cos.hex` | [go-tdx-guest](https://github.com/google/go-tdx-guest/blob/20a99b0f063f7910c68264d9e1ed1c1b87bfefdd/testing/testdata/ccel/cos-113-tdx-quote.dat) of Google (Apache-2.0) |
| `google-spr.hex` | [go-tdx-guest](https://github.com/google/go-tdx-guest/blob/20a99b0f063f7910c68264d9e1ed1c1b87bfefdd/testing/testdata/tdx_prod_quote_SPR_E4.dat) of Google (Apache-2.0) |
| `automata.hex` | [automata-dcap-attestation](https://github.com/automata-network/automata-dcap-attestation/blob/5962363a6cce70fa6da70bb412e0a9ababe97d95/rust-crates/samples/quotev4.hex) of Automata Network (MIT) |
