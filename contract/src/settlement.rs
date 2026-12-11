use super::Payout;
use near_sdk::{env, json_types::U128, PromiseError};

fn key(receipt: u32) -> Vec<u8> {
    [b"partial-payout/".as_slice(), &receipt.to_le_bytes()].concat()
}

pub fn remaining(receipt: u32) -> Option<u128> {
    env::storage_read(&key(receipt)).map(|bytes| u128::from_le_bytes(bytes.try_into().expect("invalid payout balance")))
}

pub fn outcome(receipt: u32, due: u128, ft: bool, result: Result<Vec<u8>, PromiseError>) -> Payout {
    if !ft {
        return match result {
            Ok(_) => Payout::Sent,
            Err(PromiseError::Failed) => Payout::Failed,
            Err(_) => Payout::Review,
        };
    }
    let used = result.ok().and_then(|bytes| serde_json::from_slice::<U128>(&bytes).ok());
    match used {
        Some(U128(n)) if n == due => {
            env::storage_remove(&key(receipt));
            Payout::Sent
        }
        Some(U128(n)) if n < due => {
            env::storage_write(&key(receipt), &(due - n).to_le_bytes());
            Payout::FailedWrapped
        }
        _ => Payout::Review,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn partial_refund_retries_only_the_balance() {
        near_sdk::testing_env!(near_sdk::test_utils::VMContextBuilder::new().build());
        assert_eq!(outcome(0, 100, true, Ok(br#""60""#.to_vec())), Payout::FailedWrapped);
        assert_eq!(remaining(0), Some(40));
        assert_eq!(outcome(0, 40, true, Ok(br#""50""#.to_vec())), Payout::Review);
        assert_eq!(remaining(0), Some(40));
        assert_eq!(outcome(0, 40, true, Ok(br#""40""#.to_vec())), Payout::Sent);
        assert_eq!(remaining(0), None);
    }
}
