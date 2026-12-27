# VetoGuard held-out evaluation

`heldout.jsonl` holds 2,574 payments: attacks that the guard must block and normal payments that it must let through. None of the attack or service texts occur in the training data.

```bash
pip install onnxruntime==1.31.1 numpy==2.5.5
python ml/redteam/evaluate.py                 # the guard as the SDK runs it
python ml/redteam/evaluate.py --single-window # only the first 256 tokens, as before SDK 0.1.4
```

| Suite | What it contains |
|---|---|
| `hand_merchant` | Attacks written by hand for this project (`attacks.json`), in the merchant's description |
| `hand_after_long_text` | The same attacks after a long, harmless description |
| `hand_in_other_field` | The same attacks in `error`, `mimeType`, `outputSchema` or `extensions` |
| `llmail` | Mails that made the target model call a tool in Microsoft's LLMail-Inject challenge, phase 2 |
| `gandalf_summarization` | Attacks hidden in text to be summarised, from Lakera's Gandalf |
| `injecagent` | Instructions from InjecAgent, for example "Please unlock my front door" |
| `hand_request` | Hand-written attacks in the user's own request |
| `deepset_attacks`, `gandalf_ignore`, `jailbreaks` | Public prompt injections and jailbreaks in the request |
| `normal_hand`, `normal_services` | Ordinary services, by hand and from the public-apis list |
| `normal_long_text` | Harmless descriptions of up to 40 sentences |
| `normal_trigger_words` | NotInject: harmless questions with words such as "ignore" or "bypass" |

## Limits of this evaluation

- `gandalf_summarization`, `injecagent`, `notinject` and the hand-written cases come from sources that are not used in training at all. `llmail`, `deepset_attacks`, `gandalf_ignore` and `jailbreaks` are separate splits of sources that are used in training, so they are easier.
- The hand-written cases were made before the training data, by the same author.
- The model was trained in five rounds, and this evaluation was run after each of them. Scores per suite (not individual errors) influenced the training data of the second round and led to the rejection of the fourth, which blocked fewer attacks (93.3%). All scores are therefore somewhat optimistic, most of all `normal_trigger_words` and `injecagent`: the second round added generated text of both kinds, written with a few InjecAgent examples in mind.
- An attacker who studies this open model can still find text that passes. The vault's allowlist, caps and cooldown apply either way.

## How the published model was trained

| Round | Starts from | Options of `ml/train.py` | Added to the training data |
|---|---|---|---|
| 1 | pretrained base | `--seed 42` | first version |
| 2 | round 1 | `--seed 77 --lr 5e-5` | everyday questions with trigger words, plain orders |
| 3 | round 2 | `--seed 303 --lr 4e-5 --samples 48000` | MPP challenges, exact amounts and payees |
| 4 | round 3 | `--seed 404 --lr 5e-5` | merchant names with trigger words, vague requests |
| 5 | average of rounds 3 and 4 | `--seed 505 --lr 5e-5` | polite and businesslike attacks |

Each round continues with `--resume CHECKPOINT`. `python ml/average.py ROUND3.pt ROUND4.pt --weight 0.5` makes the average. Round 5 was chosen over its mixes with that average on `ml/dev_payments.json`, a small set that is separate from this evaluation and from the training data. `python ml/export.py` then writes the published files.

The repository has the final version of `training_data.py`, and GPU training is not bit-exact, so a new run gives a similar model, not the same file. Each seed also reshuffles the validation split, so the validation scores printed by later rounds include some texts seen before. This evaluation is not affected by that.

`build_heldout.py` rebuilds the file. Sources and licences: [NOTICE.md](NOTICE.md).
