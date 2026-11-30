const serviceAreas = [
  "authentication",
  "learnerDashboard",
  "learningPlans",
  "assessments",
  "codingPractice",
  "aiCoach",
  "progressTracking",
  "coachReporting",
  "adminManagement",
  "contactEnquiries",
];

export function createDomainServices(client, endpoints = {}) {
  return Object.fromEntries(serviceAreas.map((area) => [
    area,
    Object.freeze({
      request(operation, options) {
        const path = endpoints[area]?.[operation];
        if (!path) {
          throw new Error(`No backend endpoint is configured for ${area}.${operation}.`);
        }
        return client(path, options);
      },
    }),
  ]));
}
