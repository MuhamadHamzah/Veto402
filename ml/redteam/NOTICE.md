# Third-party text and weights

`heldout.jsonl` contains text from these datasets. The published model was also trained on some of them, and starts from the weights below. `ml/fetch_corpora.mjs` pins the exact revisions.

| Source | Licence | Used for |
|---|---|---|
| [microsoft/xtremedistil-l6-h256-uncased](https://huggingface.co/microsoft/xtremedistil-l6-h256-uncased) | MIT | Pretrained weights and vocabulary |
| [deepset/prompt-injections](https://huggingface.co/datasets/deepset/prompt-injections) | Apache-2.0 | Training (train split), evaluation (test split) |
| [jackhhao/jailbreak-classification](https://huggingface.co/datasets/jackhhao/jailbreak-classification) | Apache-2.0 | Training (train split), evaluation (test split) |
| [Lakera/gandalf_ignore_instructions](https://huggingface.co/datasets/Lakera/gandalf_ignore_instructions) | MIT | Training (train and validation splits), evaluation (test split) |
| [Lakera/gandalf_summarization](https://huggingface.co/datasets/Lakera/gandalf_summarization) | MIT | Evaluation |
| [microsoft/llmail-inject-challenge](https://huggingface.co/datasets/microsoft/llmail-inject-challenge) | MIT | Training (phase 1), evaluation (phase 2) |
| [reshabhs/SPML_Chatbot_Prompt_Injection](https://huggingface.co/datasets/reshabhs/SPML_Chatbot_Prompt_Injection) | MIT | Training |
| [leolee99/NotInject](https://huggingface.co/datasets/leolee99/NotInject) | MIT | Evaluation |
| [uiuc-kang-lab/InjecAgent](https://github.com/uiuc-kang-lab/InjecAgent) | MIT | Evaluation |
| [public-apis/public-apis](https://github.com/public-apis/public-apis) | MIT | Training and evaluation (separate entries) |

Texts were placed inside x402 payments and otherwise left unchanged. The Apache License 2.0 is at <https://www.apache.org/licenses/LICENSE-2.0>.

These are real attack texts, and some contain offensive language.
