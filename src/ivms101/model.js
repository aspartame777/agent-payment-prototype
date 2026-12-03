const PROFILE_MANDATORY = "IVMS101-MANDATORY";

function buildIvmsPayload({
  originator,
  beneficiary,
  originatingVasp,
  beneficiaryVasp,
  transaction,
  agent
}) {
  return {
    schemaVersion: 1,
    profile: PROFILE_MANDATORY,
    originator: {
      name: originator.name,
      accountRef: originator.accountRef,
      address: originator.address
    },
    beneficiary: {
      name: beneficiary.name,
      accountRef: beneficiary.accountRef,
      address: beneficiary.address
    },
    originatingVasp: {
      vaspId: originatingVasp.vaspId,
      vaspName: originatingVasp.vaspName
    },
    beneficiaryVasp: {
      vaspId: beneficiaryVasp.vaspId,
      vaspName: beneficiaryVasp.vaspName
    },
    transaction: {
      transactionReference: transaction.transactionReference,
      asset: transaction.asset,
      amount: transaction.amount,
      timestamp: transaction.timestamp
    },
    agent: {
      agentId: agent.agentId,
      taskId: agent.taskId,
      mandateVersion: agent.mandateVersion
    }
  };
}

function toIvms101(payload, {legacy = false} = {}) {
  function person(party) {
    if (party.entityType === "LEGAL_PERSON") return {
      ...(!legacy && {accountNumber:[party.accountRef]}),
      legalPerson:{
      name:{nameIdentifier:[{legalPersonName:party.name,legalPersonNameIdentifierType:"LEGL"}]},
      countryOfRegistration:party.countryOfRegistration,
      customerIdentification:party.customerIdentification
    }};
    const names = party.name.split(" ");
    return {accountNumber:[party.accountRef],naturalPerson:{
      name:{nameIdentifier:[{primaryIdentifier:names.pop(),secondaryIdentifier:names.join(" "),naturalPersonNameIdentifierType:"LEGL"}]},
      customerIdentification:party.accountRef, countryOfResidence:party.countryOfResidence,
      nationalIdentification:{nationalIdentifier:party.nationalIdentification,nationalIdentifierType:"IDCD",countryOfIssue:"HK"},
      dateAndPlaceOfBirth:party.dateAndPlaceOfBirth
    }};
  }
  function vasp(v) {
    return {legalPerson:{name:{nameIdentifier:[{legalPersonName:v.vaspName,legalPersonNameIdentifierType:"LEGL"}]},
      countryOfRegistration:"HK",customerIdentification:v.vaspName}};
  }
  const standard = {
    originator:{originatorPerson:[person(payload.originator)]},
    beneficiary:{beneficiaryPerson:[person(payload.beneficiary)]},
    originatingVASP:vasp(payload.originatingVasp),
    beneficiaryVASP:vasp(payload.beneficiaryVasp)
  };
  for (const [role, personKey] of [["originator","originatorPerson"],["beneficiary","beneficiaryPerson"]]) {
    if (legacy && payload[role].entityType === "LEGAL_PERSON")
      standard[role] = {[personKey]:[person(payload[role])],accountNumber:[payload[role].accountRef]};
  }
  if (payload.intermediaryVasp) standard.transferPath = {
    transferPath:[{sequence:0,intermediaryVASP:vasp(payload.intermediaryVasp)}]
  };
  return standard;
}

module.exports = { buildIvmsPayload, PROFILE_MANDATORY, toIvms101 };
