# The purpose model

The owner of a wallet writes in one sentence what an agent may buy, for example "Weather data for Jakarta". Before the guard signs a payment, this model compares the sentence with what the shop says it sells. It answers one question: does this purchase fit?

The model reads three texts: the sentence (at most 64 tokens), the start of the shop's description (144) and the start of the address that is paid for (44). It is a 6-layer encoder, runs on the CPU and needs no network.

## How well it works

There are two tests. Training never saw either of them.

- `heldout.txt` has 51 sentences and 61 real `x402` services with their own descriptions, `heldout_scams.txt` 18 payments that sell nothing, for example a "deposit". Every sentence is tried with every offer, unless their topics overlap.
- `heldout_close.txt` is harder. For each of 61 other sentences it has two offers that fit and four that only sound like it, such as "Restaurant reviews in Lisbon" for "Hotel in Lisbon for two nights".

| Threshold of the SDK | Now: 0.5 | Previous model (SDK 0.2.1): 0.9 |
|---|---|---|
| Purchases that fit, allowed | `94.8%` (73 of 77) | `93.5%` (72 of 77) |
| Other goods, refused | `99.0%` (2,828 of 2,858) | `98.5%` (2,816 of 2,858) |
| Payments that sell nothing, refused | `99.7%` (915 of 918) | `99.9%` (917 of 918) |
| Offers that only sound like it, refused | `92.6%` (226 of 244) | `62.7%` (153 of 244) |
| Offers of that test that fit, allowed | `90.2%` (110 of 122) | `90.2%` (110 of 122) |

```bash
pip install onnxruntime==1.31.1 numpy==2.5.5
python ml/purpose/evaluate.py   # also lists every wrong answer
```

The threshold does not come from these tests. It was chosen with other sentences, and with 36 topics and a fifth of the real services that trial models had not seen. The published model was then trained on those topics and services as well.

## Limits of this evaluation

- The author of the project wrote the sentences of both tests, the offers of the harder one and most of the training data. Other owners and shops will write differently. The harder test was finished before the training data that teaches such differences, and the texts of the training data that resembled a test were left out.
- The descriptions in `heldout.txt` come from a public list, which cuts them after about 130 characters. Of the 76 services chosen, 15 were left out before any run: ten whose description is about something else or unclear, and five that resemble a service in the training data.
- `heldout.txt` was also run for the previous models. No training data and no threshold came from it. The harder test was run once, for this model and for the previous one.
- Most topics of the tests also occur in the training data, with other shops and other sentences. New topics are harder: trial models that had not seen the 36 topics allowed about 62% of the fitting purchases there, and about 3% of the others.
- Sentences that can mean many things are the weakest: "See the adverts of our competitors" and "Company profiles for our sales team" account for 9 of the 30 wrong purchases that pass.
- Some offers that only sound right still pass, for example "Restaurants with gluten-free dishes" for "Gluten-free recipes".
- The model knows few abbreviations. For "Exchange rate of the euro to the rupiah" it refuses "Convert EUR to IDR".
- The model sees what a sentence is about, not what it forbids: it takes "Anything except gambling" for permission to gamble. So the SDK refuses sentences with words such as "except", "not" or "without" (`cleanPurpose`).

## What it was trained on

| File | Content |
|---|---|
| `topics.txt`, `sentences.txt` | 387 topics with 4,125 offers, and 3,173 sentences of owners, written for this project |
| `broad.txt`, `apart.txt` | Sentences that cover several topics, such as "Plan my holiday in Lisbon", and topics that are close but still different purchases, such as coin prices and trading signals |
| `exact.txt` | 370 sentences about one certain purchase, with offers that fit and offers that only sound like it |
| `kinds.txt`, `things.txt`, `covers.txt` | Make such pairs in large numbers: the same purchase in another city, or another purchase about the same thing, such as a book about tea for the price of tea |
| `confused.txt` | Offers that a former model took for something else, such as "Yield farming returns" for agriculture |
| `listings.txt` | 1,214 real `x402` services. Their topics came from keyword rules and were corrected by reading every service. 1,077 of them have a sentence that they fit and one that they do not. Services that appear in `heldout.txt` were left out |
| `apis.txt`, `asked.txt` | Topics of public API descriptions, and for 1,355 of them such a pair of sentences |
| `ml/data/corpora` | Those public API descriptions, requests to AI agents with the tools that answer them (ToolACE), and searches in a shop with matching products (ESCI) |

`data.py` makes pairs from them: a sentence and an offer that belong together, or that do not. Some offers are bait, such as "Refundable deposit for weather data", which must be refused.

The published model is the average of the weights of three trainings that differ only in their random numbers. On the texts that were kept out of training, such an average told fitting and other offers apart better than each training alone.

```bash
node ml/fetch_corpora.mjs             # see its header for the one-time install
python ml/purpose/purpose_train.py    # keeps 36 topics out, to compare models and choose the threshold
for seed in 11 12 13; do             # the published model
  python ml/purpose/purpose_train.py --all-topics --seed $seed --out ml/checkpoints/purpose_$seed.pt
done
python ml/purpose/export.py ml/checkpoints/purpose_*.pt   # averages them; writes ml/artifacts/purpose_int8.onnx and ml/tests/purpose_vectors.json
```

GPU training is not bit-exact, so a new run gives a similar model, not the same file.

## Sources and licences

| Source | Licence | Used for |
|---|---|---|
| [cross-encoder/ms-marco-MiniLM-L6-v2](https://huggingface.co/cross-encoder/ms-marco-MiniLM-L6-v2) | Apache-2.0 | Pretrained weights |
| [awesome-x402-apis](https://github.com/mechatomic1-design/awesome-x402-apis) | MIT | Training (`listings.txt`) and evaluation (`heldout.txt`), separate services |
| [Team-ACE/ToolACE](https://huggingface.co/datasets/Team-ACE/ToolACE) | Apache-2.0 | Training |
| [tasksource/esci](https://huggingface.co/datasets/tasksource/esci), Amazon's Shopping Queries dataset | Apache-2.0 | Training |
| [public-apis/public-apis](https://github.com/public-apis/public-apis) | MIT | Training |
