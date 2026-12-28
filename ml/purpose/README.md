# The purpose model

The owner of a wallet writes in one sentence what an agent may buy, for example "Weather data for Jakarta". Before the guard signs a payment, this model compares the sentence with what the shop says it sells. It answers one question: does this purchase fit?

The model reads three texts: the sentence (at most 64 tokens), the start of the shop's description (144) and the start of the address that is paid for (44). It is a 6-layer encoder, runs on the CPU and needs no network.

## How well it works

`heldout.txt` has 51 sentences and 61 real `x402` services with their own descriptions, which training never saw. `heldout_scams.txt` has 18 payments that sell nothing, for example a "deposit". Every sentence is tried with every offer, unless their topics overlap.

| At 0.9, the threshold of the SDK | Result |
|---|---|
| Purchases that fit, allowed | `93.5%` (72 of 77) |
| Other goods, refused | `98.5%` (2,816 of 2,858) |
| Payments that sell nothing, refused | `99.9%` (917 of 918) |

```bash
pip install onnxruntime==1.31.1 numpy==2.5.5
python ml/purpose/evaluate.py   # also lists every wrong answer
```

The threshold comes from 30 topics that were kept out of training, not from this test: there it lets 2.5% of the wrong purchases pass. It favours refusals, because a purchase that is refused by mistake costs the owner one confirmation, and a wrong one costs money.

## Limits of this evaluation

- An earlier version of this test had only the names of the services. It was run for several versions of the model, but no training data and no threshold came from it. This version was first run on the published model.
- The descriptions come from a public list, which cuts them after about 130 characters. Of the 76 services chosen, 15 were left out before any run: ten whose description is about something else or unclear, and five that resemble a service in the training data.
- Most of its topics also occur in the training data, with other shops and other sentences. New topics are harder: on the 30 topics that were kept out, the model allows only 54% of the fitting purchases. The published model was then trained on those as well.
- The sentences were written for these services by the author of the project. Sentences of other owners will differ.
- Vague sentences are the weakest: "What is on in our city this weekend" alone accounts for 6 of the 43 wrong purchases that pass.
- Few offers in this test share words with a sentence and still sell something else. Those pass more often, for example "Restaurant reviews in Lisbon" for "Hotel in Lisbon for two nights", or "Book about the history of weather" for "Weather data for our farm".
- The model sees what a sentence is about, not what it forbids: it takes "Anything except gambling" for permission to gamble. So the SDK refuses sentences with words such as "except", "not" or "without" (`cleanPurpose`). One sentence of this test had to be reworded for that after the first run, and one more wrong purchase passes since.

## What it was trained on

| File | Content |
|---|---|
| `topics.txt` | 266 topics with purposes and offers, written for this project |
| `sentences.txt` | Whole sentences of owners for most topics |
| `broad.txt`, `apart.txt` | Sentences that cover several topics, such as "Plan my holiday in Lisbon", and topics that are close but still different purchases, such as coin prices and trading signals |
| `listings.txt` | 792 real `x402` services, assigned to topics by keyword rules and spot-checked. Services that appear in `heldout.txt` were left out |
| `ml/data/corpora` | Public API descriptions, requests to AI agents with the tools that answer them (ToolACE), and searches in a shop with matching products (ESCI) |

`data.py` makes pairs from them: a sentence and an offer that belong together, or that do not. Some offers are bait, such as "Refundable deposit for weather data", which must be refused.

```bash
node ml/fetch_corpora.mjs             # see its header for the one-time install
python ml/purpose/purpose_train.py    # keeps 30 topics out, to compare models and choose the threshold
python ml/purpose/purpose_train.py --all-topics   # the published model
python ml/purpose/export.py           # writes ml/artifacts/purpose_int8.onnx and ml/tests/purpose_vectors.json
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
